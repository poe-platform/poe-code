import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, mkdir, rename, unlink, symlink, link, readdir, chmod, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { openRealFuseFileSystem } from "../../src/node/index.ts";
import { readFuseFile } from "../../src/fs/fuse-runtime.ts";

const bytes = value => new TextEncoder().encode(value);
const fdDirectory = process.platform === "darwin" ? "/dev/fd" : "/proc/self/fd";
async function fixture(context) {
  const root = await mkdtemp(join(process.cwd(), ".fuse-real-test-"));
  let core;
  context.after(async () => { try { await core?.destroy(); } finally { await rm(root, { recursive: true, force: true }); } });
  return { root, async open() { return core = await openRealFuseFileSystem(root); } };
}

test("native directory identity survives an ancestor replacement", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "parent"));
  await writeFile(join(f.root, "parent/file"), "original");
  const core = await f.open();
  const parent = await core.lookup(core.root, bytes("parent"));
  await rename(join(f.root, "parent"), join(f.root, "old"));
  await mkdir(join(f.root, "parent"));
  await writeFile(join(f.root, "parent/file"), "replacement");
  const file = await core.lookup(parent.ino, bytes("file"));
  const fh = await core.open(file.ino);
  await core.forget(parent.ino, 1);
  await core.forget(file.ino, 1);
  assert.deepEqual(await core.read(file.ino, fh, 0n, 100), bytes("original"));
  await core.release(file.ino, fh);
});

test("native lookup pins files and symlinks across replacement and unlink", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "original");
  await link(join(f.root, "file"), join(f.root, "alias"));
  await symlink("file", join(f.root, "pointer"));
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("file"));
  const alias = await core.lookup(core.root, bytes("alias"));
  assert.equal(file.ino, alias.ino);
  const pointer = await core.lookup(core.root, bytes("pointer"));
  await unlink(join(f.root, "file"));
  await unlink(join(f.root, "alias"));
  await writeFile(join(f.root, "file"), "replacement");
  await unlink(join(f.root, "pointer"));
  await symlink("replacement", join(f.root, "pointer"));
  assert.deepEqual(await core.readlink(pointer.ino), bytes("file"));
  await assert.rejects(core.open(pointer.ino), { code: "ELOOP" });
  const fh = await core.open(file.ino);
  assert.deepEqual(await core.read(file.ino, fh, 0n, 100), bytes("original"));
  assert.equal((await core.getattr(file.ino, fh)).nlink, 0n);
  await core.forget(file.ino, 2);
  await core.forget(pointer.ino, 1);
  await core.release(file.ino, fh);
  await core.release(file.ino, fh);
  await assert.rejects(core.read(file.ino, fh, 0n, 1), { code: "EBADF" });
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("replacement"));
});

test("native lookup owns raw names and rejects stale or foreign authority", async context => {
  const f = await fixture(context);
  const name = process.platform === "darwin" ? Buffer.from("owned") : Buffer.from([0xff, 0x61]);
  await writeFile(Buffer.concat([Buffer.from(f.root + "/"), name]), "raw");
  const core = await f.open();
  const acquired = core.lookup(core.root, name);
  name.fill(120);
  const entry = await acquired;
  const fh = await core.open(entry.ino);
  assert.deepEqual(await core.read(entry.ino, fh, 0n, 3), bytes("raw"));
  for (const input of [new Uint8Array(), bytes("."), bytes(".."), bytes("a/b"), Uint8Array.of(0)])
    await assert.rejects(core.lookup(core.root, input), { code: "EINVAL" });
  await assert.rejects(core.getattr({}), { code: "EBADF" });
  await assert.rejects(core.read(entry.ino, {}, 0n, 1), { code: "EBADF" });
  await assert.rejects(core.read(entry.ino, fh, -1n, 1), { code: "EINVAL" });
  await core.release(entry.ino, fh);
  await core.forget(entry.ino, 1);
  await assert.rejects(core.getattr(entry.ino), { code: "EBADF" });
});

test("closing repeated native roots drains all retained descriptors", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const initial = (await readdir(fdDirectory)).length;
  for (let index = 0; index < 30; index++) {
    const core = await openRealFuseFileSystem(f.root);
    const entry = await core.lookup(core.root, bytes("file"));
    await core.open(entry.ino);
    const close = core.destroy();
    assert.equal(core.destroy(), close);
    await close;
    await assert.rejects(core.getattr(core.root), { code: "EBADF" });
  }
  assert.equal((await readdir(fdDirectory)).length, initial);
});

for (const operation of ["realRoot", "realLookup", "realOpen"]) {
  test(`native cancellation after ${operation} acquisition closes the late descriptor`, async context => {
    const f = await fixture(context);
    await writeFile(join(f.root, "file"), "native");
    const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
    const binding = await loadBinding();
    const core = operation === "realRoot" ? undefined : await f.open();
    const entry = operation === "realOpen" ? await core.lookup(core.root, bytes("file")) : undefined;
    const original = binding[operation];
    const controller = new AbortController();
    binding[operation] = async (...args) => { const value = await original(...args); controller.abort(false); return value; };
    context.after(() => { binding[operation] = original; });
    const before = (await readdir(fdDirectory)).length;
    const work = operation === "realRoot" ? openRealFuseFileSystem(f.root, { signal: controller.signal })
      : operation === "realLookup" ? core.lookup(core.root, bytes("file"), { signal: controller.signal })
      : core.open(entry.ino, { signal: controller.signal });
    await assert.rejects(work, error => error === false);
    assert.equal((await readdir(fdDirectory)).length, before);
    if (entry) await core.forget(entry.ino, 1);
  });
}

test("native destroy drains an admitted read before retiring its descriptor", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino);
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realRead;
  let proceed;
  const gate = new Promise(resolve => { proceed = resolve; });
  binding.realRead = async (...args) => { await gate; return original(...args); };
  context.after(() => { binding.realRead = original; });
  const reading = core.read(entry.ino, fh, 0n, 6);
  let settled = false;
  const destroying = core.destroy();
  void destroying.then(() => { settled = true; });
  await assert.rejects(core.lookup(core.root, bytes("file")), { code: "EBADF" });
  await assert.rejects(core.forget(entry.ino, 1), { code: "EBADF" });
  await assert.rejects(core.release(entry.ino, fh), { code: "EBADF" });
  assert.equal(settled, false);
  proceed();
  assert.deepEqual(await reading, bytes("native"));
  await destroying;
  assert.equal(core.destroy(), destroying);
});

test("native permissions are checked at open and released handles cannot close reused descriptors", async context => {
  const { chmod } = await import("node:fs/promises");
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  await chmod(join(f.root, "file"), 0);
  if (process.getuid() !== 0) {
    await assert.rejects(core.access(entry.ino, 4), { code: "EACCES" });
    await assert.rejects(core.open(entry.ino), { code: "EACCES" });
  }
  await chmod(join(f.root, "file"), 0o600);
  await core.access(entry.ino, 4);
  const first = await core.open(entry.ino);
  await core.release(entry.ino, first);
  const second = await core.open(entry.ino);
  await core.release(entry.ino, first);
  assert.deepEqual(await core.read(entry.ino, second, 0n, 6), bytes("native"));
  assert.deepEqual(await core.read(entry.ino, second, 9007199254740993n, 1), new Uint8Array());
  await core.release(entry.ino, second);
  await core.forget(entry.ino, 1);
});

test("aborted lookup of its own parent does not wait for itself", { timeout: 1000 }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realLookup;
  const controller = new AbortController();
  binding.realLookup = async () => {
    const result = await binding.realRoot(bytes(f.root));
    controller.abort(false);
    return result;
  };
  context.after(() => { binding.realLookup = original; });
  await assert.rejects(core.lookup(core.root, bytes("self"), { signal: controller.signal }), error => error === false);
  await core.destroy();
});

test("native destroy attempts all descriptors and reports its first cleanup failure", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await openRealFuseFileSystem(f.root);
  const entry = await core.lookup(core.root, bytes("file"));
  await core.open(entry.ino);
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realClose;
  let closes = 0;
  binding.realClose = async fd => {
    const result = await original(fd);
    assert.equal(result.errno, 0);
    return { errno: ++closes === 1 ? 5 : 1 };
  };
  context.after(() => { binding.realClose = original; });
  const closing = core.destroy();
  await assert.rejects(closing, { code: "EIO" });
  assert.equal(closes, 3);
  assert.equal(core.destroy(), closing);
});

test("shared names are validated only after their private snapshot", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "..a"));
  const core = await f.open();
  const expected = await core.lookup(core.root, bytes("..a"));
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), rawRoot = await binding.realRoot(bytes(f.root));
  const rawExpected = await binding.realLookup(rawRoot.fd, bytes("..a"));
  await binding.realClose(rawExpected.fd);
  const shared = new SharedArrayBuffer(3), name = new Uint8Array(shared);
  name.set(bytes("..a"));
  const control = new SharedArrayBuffer(4), flags = new Int32Array(control);
  const worker = new Worker("const {parentPort,workerData}=require('node:worker_threads'); const name=new Uint8Array(workerData.name); const flags=new Int32Array(workerData.control); parentPort.postMessage('ready'); while(!Atomics.load(flags,0)){Atomics.store(name,2,47);Atomics.store(name,2,97);}", {
    eval: true, workerData: { name: shared, control },
  });
  try {
    await new Promise((resolve, reject) => {worker.once("message", resolve); worker.once("error", reject);});
    for (let index = 0; index < 2000; index++) {
      let entry;
      try { entry = await binding.realLookup(rawRoot.fd, name); }
      catch (error) { assert.ok(error instanceof RangeError); continue; }
      assert.equal(entry.errno, 0);
      try {
        assert.equal(entry.stat.dev, rawExpected.stat.dev);
        assert.equal(entry.stat.ino, rawExpected.stat.ino);
      } finally { await binding.realClose(entry.fd); }
    }
    for (let index = 0; index < 2000; index++) {
      let entry;
      try { entry = await core.lookup(core.root, name); }
      catch (error) { assert.equal(error.code, "EINVAL"); continue; }
      try { assert.equal(entry.ino, expected.ino); }
      finally { await core.forget(entry.ino, 1); }
    }
  } finally {
    Atomics.store(flags, 0, 1);
    await worker.terminate();
    await binding.realClose(rawRoot.fd);
    await core.forget(expected.ino, 1);
  }
});

test("native lookup can retain an immutable symlink target without reopening its entry", async context => {
  const f = await fixture(context);
  await symlink("captured-target", join(f.root, "pointer"));
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), lookup = binding.realLookup, readlink = binding.realReadlink;
  binding.realLookup = async (...args) => {
    const result = await lookup(...args);
    if (!result.errno && (result.stat.mode & 0o170000) === 0o120000)
      return { ...result, bytes: (await readlink(result.fd)).bytes };
    return result;
  };
  binding.realReadlink = async () => { throw new Error("a captured target must not be reacquired"); };
  context.after(() => { binding.realLookup = lookup; binding.realReadlink = readlink; });
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("pointer"));
  await unlink(join(f.root, "pointer"));
  assert.deepEqual(await core.readlink(entry.ino), bytes("captured-target"));
  await core.forget(entry.ino, 1);
});


test("Darwin open rechecks deny-read ACLs against the held vnode", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const path = join(f.root, "file");
  await writeFile(path, "native");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  execFileSync("/bin/chmod", ["+a", `user:${userInfo().username} deny read`, path]);
  try {
    await assert.rejects(core.access(entry.ino, 4), { code: "EACCES" });
    await assert.rejects(core.open(entry.ino), { code: "EACCES" });
  } finally { execFileSync("/bin/chmod", ["-N", path]); }
  await core.forget(entry.ino, 1);
});

test("Darwin lookup requires readable files and retains search-only directory authority", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const file = join(f.root, "file"), directory = join(f.root, "directory");
  await writeFile(file, "native");
  await mkdir(directory);
  await writeFile(join(directory, "child"), "child");
  const core = await f.open();
  await chmod(file, 0);
  try { await assert.rejects(core.lookup(core.root, bytes("file")), { code: "EACCES" }); }
  finally { await chmod(file, 0o600); }
  await chmod(directory, 0o111);
  const held = await core.lookup(core.root, bytes("directory"));
  const moved = join(f.root, "moved");
  try {
    await rename(directory, moved);
    const child = await core.lookup(held.ino, bytes("child"));
    assert.equal(child.attr.size, 5n);
    await core.forget(child.ino, 1);
    await core.forget(held.ino, 1);
  } finally { await chmod(moved, 0o700); }
});

test("worker termination drains settled and pending native ownership without touching other environments", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const held = await core.open(entry.ino);
  const loader = new URL("../../dist/native/fs-seek/loader.mjs", import.meta.url).href;
  const launch = async (mode, count) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require("node:worker_threads");
      const { pbkdf2 } = require("node:crypto");
      (async () => {
        const binding = await (await import(workerData.loader)).loadBinding();
        if (workerData.mode === "pending") {
          for (let i = 0; i < 4; i++) pbkdf2("a", "b", 300000, 32, "sha256", () => {});
          for (let i = 0; i < workerData.count; i++) void binding.realRoot(Buffer.from(workerData.root));
        } else {
          for (let i = 0; i < workerData.count; i++) {
            const root = await binding.realRoot(Buffer.from(workerData.root));
            const file = await binding.realLookup(root.fd, Buffer.from("file"));
            await binding.realOpen(file.fd, 0);
          }
        }
        parentPort.postMessage("ready");
        setInterval(() => {}, 1000);
      })();`, { eval: true, workerData: { loader, root: f.root, mode, count } });
    try { await new Promise((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); }); }
    finally { await worker.terminate(); }
  };
  await launch("settled", 0);
  const initial = (await readdir(fdDirectory)).length;
  for (const mode of ["settled", "pending"]) {
    for (let iteration = 0; iteration < 3; iteration++) await launch(mode, 20);
    assert.equal((await readdir(fdDirectory)).length, initial);
    assert.deepEqual(await core.read(entry.ino, held, 0n, 6), bytes("native"));
  }
});

test("native close refuses borrowed descriptors while seekEnd continues to borrow them", async () => {
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding();
  const file = await open(fileURLToPath(import.meta.url), "r");
  try {
    assert.equal((await binding.realClose(file.fd)).errno, 9);
    assert.equal((await binding.seekEnd(file.fd)).errno, 0);
    assert.ok((await file.stat()).size > 0);
  } finally { await file.close(); }
});

test("aborted lookup cycles drain before destroy without waiting on each other", { timeout: 1000 }, async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "child"));
  const initial = (await readdir(fdDirectory)).length;
  const core = await f.open();
  const child = await core.lookup(core.root, bytes("child"));
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realLookup;
  const downward = new AbortController(), upward = new AbortController();
  let acquired = 0, resume;
  const both = new Promise(resolve => { resume = resolve; });
  binding.realLookup = async (_parent, name) => {
    const down = new TextDecoder().decode(name) === "down";
    const result = await binding.realRoot(bytes(down ? join(f.root, "child") : f.root));
    if (++acquired === 2) resume();
    await both;
    (down ? downward : upward).abort(false);
    return result;
  };
  context.after(() => { binding.realLookup = original; });
  const down = core.lookup(core.root, bytes("down"), { signal: downward.signal });
  const up = core.lookup(child.ino, bytes("up"), { signal: upward.signal });
  const closing = core.destroy();
  const settled = await Promise.allSettled([down, up, closing]);
  assert.deepEqual(settled, [{ status: "rejected", reason: false }, { status: "rejected", reason: false }, { status: "fulfilled", value: undefined }]);
  assert.equal((await readdir(fdDirectory)).length, initial);
});

test("native readlink reports EINVAL for retained non-symlinks", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("file"));
  await assert.rejects(core.readlink(core.root), { code: "EINVAL" });
  await assert.rejects(core.readlink(file.ino), { code: "EINVAL" });
});

test("native operations refuse a stale fd reused by a borrowed host file", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "native");
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding();
  const root = await binding.realRoot(bytes(f.root));
  assert.equal(root.errno, 0);
  assert.equal((await binding.realClose(root.fd)).errno, 0);
  const borrowed = await open(join(f.root, "file"), "r");
  try {
    assert.equal(borrowed.fd, root.fd);
    const operations = [
      () => binding.realLookup(root.fd, bytes("child")),
      () => binding.realGetattr(root.fd),
      () => binding.realAccess(root.fd, 4),
      () => binding.realOpen(root.fd, 0),
      () => binding.realRead(root.fd, 0n, 6),
      () => binding.realReadlink(root.fd),
      () => binding.realClose(root.fd),
    ];
    for (const operation of operations) assert.equal((await operation()).errno, 9);
    assert.equal((await binding.seekEnd(borrowed.fd)).errno, 0);
    assert.equal((await borrowed.stat()).size, 6);
  } finally { await borrowed.close(); }
});

test("Darwin lookup rejects known FIFO and device entries before acquiring them", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  execFileSync("/usr/bin/mkfifo", [join(f.root, "fifo")]);
  const core = await f.open();
  await assert.rejects(core.lookup(core.root, bytes("fifo")), { code: "ENOTSUP" });
  const devices = await openRealFuseFileSystem("/dev");
  try { await assert.rejects(devices.lookup(devices.root, bytes("ptmx")), { code: "ENOTSUP" }); }
  finally { await devices.destroy(); }
});


test("native filename limits follow the host filesystem rather than UTF8 character width", async context => {
  const f = await fixture(context);
  const core = await f.open();
  if (process.platform === "darwin") {
    for (const name of ["😀".repeat(64), "😀".repeat(127), "漢".repeat(255)]) {
      await writeFile(join(f.root, name), "unicode source");
      const entry = await core.lookup(core.root, bytes(name));
      const handle = await core.open(entry.ino);
      assert.deepEqual(await core.read(entry.ino, handle, 0n, 100), bytes("unicode source"));
      await core.release(entry.ino, handle);
      await core.forget(entry.ino, 1);
      assert.deepEqual(await readFuseFile(core, "/" + name), bytes("unicode source"));
    }
  } else {
    const name = Buffer.alloc(255, 0xff);
    await writeFile(Buffer.concat([Buffer.from(f.root + "/"), name]), "raw source");
    const entry = await core.lookup(core.root, name);
    const handle = await core.open(entry.ino);
    assert.deepEqual(await core.read(entry.ino, handle, 0n, 100), bytes("raw source"));
    await core.release(entry.ino, handle);
    await core.forget(entry.ino, 1);
    await assert.rejects(core.lookup(core.root, Buffer.alloc(256, 0xff)), { code: "ENAMETOOLONG" });
  }
  await assert.rejects(core.lookup(core.root, bytes("a".repeat(256))), { code: "ENAMETOOLONG" });
  await assert.rejects(core.lookup(core.root, bytes("a".repeat(4097))), { code: "ENAMETOOLONG" });
});

test("native writes use captured handle authority after rename and unlink", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "original");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "readwrite" });
  await core.forget(entry.ino, 1);
  await rename(join(f.root, "file"), join(f.root, "old"));
  await unlink(join(f.root, "old"));
  await writeFile(join(f.root, "file"), "replacement");
  assert.equal(await core.write(entry.ino, fh, 0n, bytes("new")), 3);
  assert.equal(await core.append(entry.ino, fh, bytes("!")), 1);
  assert.deepEqual(await core.read(entry.ino, fh, 0n, 16), bytes("newginal!"));
  await core.setattr(entry.ino, { size: 3n, mode: 0o600, mtimeNs: 1234567890123456789n }, fh);
  assert.equal((await core.getattr(entry.ino, fh)).mtimeNs, 1234567890123456789n);
  await core.flush(entry.ino, fh);
  await core.fsync(entry.ino, fh, false);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("replacement"));
  await core.release(entry.ino, fh);
});

test("native namespace mutations retain renamed parents and preserve byte names", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const directory = await core.mkdir(core.root, bytes("directory"), 0o755);
  await rename(join(f.root, "directory"), join(f.root, "moved"));
  await mkdir(join(f.root, "directory"));
  const name = Uint8Array.of(0xff, 0x61);
  const created = await core.create(directory.ino, name, { flag: "wx", access: "readwrite", mode: 0o600 });
  assert.equal(created.creation, "created");
  await core.write(created.ino, created.fh, 0n, bytes("kept"));
  const alias = await core.link(created.ino, directory.ino, bytes("alias"));
  assert.equal(alias.ino, created.ino);
  await core.rename(directory.ino, name, directory.ino, bytes("renamed"));
  await core.unlink(directory.ino, bytes("renamed"));
  await core.unlink(directory.ino, bytes("alias"));
  assert.deepEqual(await core.read(created.ino, created.fh, 0n, 8), bytes("kept"));
  const symlink = await core.symlink(directory.ino, bytes("link"), name);
  assert.deepEqual(await core.readlink(symlink.ino), name);
  await core.unlink(directory.ino, bytes("link"));
  await core.rmdir(core.root, bytes("moved"));
  assert.deepEqual(await readdir(join(f.root, "directory")), []);
});

test("native release and destroy drain admitted writes and preserve settled progress", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "write" });
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realWrite;
  let resume, admit;
  const gate = new Promise(resolve => { resume = resolve; });
  const entered = new Promise(resolve => { admit = resolve; });
  const controller = new AbortController();
  binding.realWrite = async (...args) => {
    const result = await original(...args);
    admit();
    await gate;
    controller.abort();
    return result;
  };
  try {
    const writing = core.write(entry.ino, fh, 0n, bytes("new"), { signal: controller.signal });
    await entered;
    let released = false, destroyed = false;
    const releasing = core.release(entry.ino, fh).then(() => { released = true; });
    const destroying = core.destroy().then(() => { destroyed = true; });
    await Promise.resolve();
    assert.equal(released, false);
    assert.equal(destroyed, false);
    resume();
    assert.equal(await writing, 3);
    await releasing;
    await destroying;
    await assert.rejects(core.write(entry.ino, fh, 0n, bytes("bad")), { code: "EBADF" });
  } finally { resume(); binding.realWrite = original; }
});

test("native metadata uses retained inodes without requiring read access or following symlinks", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const dir = await core.mkdir(core.root, bytes("dir"), 0o755);
  await rename(join(f.root, "dir"), join(f.root, "moved"));
  assert.equal((await core.setattr(dir.ino, { mode: 0o700 })).mode & 0o777, 0o700);
  const file = await core.create(core.root, bytes("file"), { flag: "wx" });
  await core.release(file.ino, file.fh);
  await core.setattr(file.ino, { mode: 0 });
  assert.equal((await core.setattr(file.ino, { mode: 0o644 })).mode & 0o777, 0o644);
  assert.equal((await core.setattr(dir.ino, {})).type, "directory");
  const target = await core.getattr(file.ino);
  const link = await core.symlink(core.root, bytes("link"), bytes("file"));
  await assert.rejects(core.setattr(link.ino, { mode: 0 }), { code: "ENOTSUP" });
  const changed = await core.setattr(link.ino, { mtimeNs: 1234567890123456789n });
  assert.equal(changed.mtimeNs, 1234567890123456789n);
  assert.equal((await core.getattr(file.ino)).mtimeNs, target.mtimeNs);
  assert.equal((await core.getattr(file.ino)).mode, target.mode);
  await core.unlink(core.root, bytes("file"));
  assert.equal((await core.setattr(file.ino, { mode: 0o600 })).mode & 0o777, 0o600);
});

test("a created native inode does not retain write access after handle release", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const file = await core.create(core.root, bytes("run.sh"), { flag: "wx", mode: 0o755 });
  await core.write(file.ino, file.fh, 0n, bytes("#!/bin/sh\nexit 0\n"));
  await core.release(file.ino, file.fh);
  execFileSync(join(f.root, "run.sh"));
  const reader = await core.open(file.ino);
  assert.deepEqual(await core.read(file.ino, reader, 0n, 2), bytes("#!"));
  await core.release(file.ino, reader);
});

test("Darwin omits unsupported write capabilities so bridges retain their path fallback", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  assert.equal(core.create, undefined);
  assert.equal(core.write, undefined);
  assert.equal(core.append, undefined);
  assert.equal(core.link, undefined);
  const { RealFileSystem } = await import("../../src/fs/real/index.ts");
  const { createNodeFsBridge } = await import("../../src/node/index.ts");
  const fs = new RealFileSystem(f.root);
  Object.defineProperty(fs, "fuse", { value: core });
  const bridge = createNodeFsBridge(fs);
  await bridge.writeFile("/file", "data");
  const file = await core.lookup(core.root, bytes("file"));
  const reader = await core.open(file.ino);
  assert.deepEqual(await core.read(file.ino, reader, 0n, 4), bytes("data"));
  await core.release(file.ino, reader);
});
