import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, mkdir, rename, unlink, symlink, link, readdir, chmod, open, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { openRealFuseFileSystem } from "../../src/node/index.ts";
import { readFuseFile } from "../../src/fs/fuse-runtime.ts";

const bytes = value => new TextEncoder().encode(value);
const fdDirectory = process.platform === "darwin" ? "/dev/fd" : "/proc/self/fd";

test("native publication requires explicit trusted-host semantics and preserves replaced ancestry", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "out"));
  await writeFile(join(f.root, "out/file"), "old");
  const core = await f.open();
  const parent = await core.lookup(core.root, bytes("out"));
  const original = await core.lookup(parent.ino, bytes("file"));
  const ancestors = [{ parent: core.root, name: bytes("out"), ino: parent.ino }];
  const source = { async *[Symbol.asyncIterator]() { yield bytes("new"); } };
  assert.equal(parent.attr.atomicPublication, false);
  assert.equal(parent.attr.trustedMutations, true);
  await assert.rejects(core.publish(parent.ino, bytes("file"), source, { expected: original.attr.revision, ancestors }), { code: "ENOTSUP" });
  const published = await core.publish(parent.ino, bytes("file"), source, { trusted: true, expected: original.attr.revision, ancestors });
  assert.deepEqual(await readFuseFile(core, "/out/file"), bytes("new"));
  await assert.rejects(core.publish(parent.ino, bytes("file"), source, { trusted: true, expected: original.attr.revision, ancestors }), { code: "EAGAIN" });
  await assert.rejects(core.publish(parent.ino, bytes("failed"), { async *[Symbol.asyncIterator]() { yield bytes("partial"); throw null; } }, { trusted: true, expected: null, ancestors }), error => error === null);
  await assert.rejects(core.publish(parent.ino, bytes("escaped"), { async *[Symbol.asyncIterator]() {
    yield bytes("partial");
    await rename(join(f.root, "out"), join(f.root, "moved"));
    await mkdir(join(f.root, "out"));
    await writeFile(join(f.root, "out/foreign"), "keep");
  } }, { trusted: true, expected: null, ancestors }), { code: "EAGAIN" });
  assert.deepEqual(await readdir(join(f.root, "out")), ["foreign"]);
  assert.deepEqual(await readdir(join(f.root, "moved")), ["file"]);
  await core.forget(published.ino, 1); await core.forget(original.ino, 1); await core.forget(parent.ino, 1);
});

test("native failed publication preserves a replaced staging entry", async context => {
  const f = await fixture(context);
  const core = await f.open();
  await assert.rejects(core.publish(core.root, bytes("file"), { async *[Symbol.asyncIterator]() {
    yield bytes("partial");
    const [stage] = await readdir(f.root);
    assert.ok(stage.startsWith(".safe-fs-"));
    await unlink(join(f.root, stage));
    await writeFile(join(f.root, stage), "foreign");
    throw null;
  } }, { trusted: true, expected: null }), error => error === null);
  const [stage] = await readdir(f.root);
  assert.ok(stage.startsWith(".safe-fs-"));
  assert.deepEqual(await readFuseFile(core, `/${stage}`), bytes("foreign"));
});

test("trusted native publication validates outer mount ancestry at commit", async context => {
  const f = await fixture(context);
  const native = await f.open();
  const { createMemoryFileSystem } = await import("../../src/fs/memory/index.ts");
  const { createMountFuseFileSystem } = await import("../../src/fs/mount/fuse.ts");
  const { resolveFuseParent } = await import("../../src/fs/fuse-path-mutations.ts");
  const outer = createMemoryFileSystem();
  await outer.mkdir("/outer");
  const mounted = createMountFuseFileSystem([
    { path: "/", core: outer.fuse, readOnly: false },
    { path: "/outer/host", core: native, readOnly: false },
  ]);
  context.after(async () => { await mounted.destroy(); await outer.fuse.destroy(); });
  const parent = await resolveFuseParent(mounted, "/outer/host/file");
  await assert.rejects(mounted.publish(parent.ino, parent.name, { async *[Symbol.asyncIterator]() {
    yield bytes("partial");
    await outer.rename("/outer", "/moved");
    await outer.mkdir("/outer");
  } }, { trusted: true, expected: null, ancestors: parent.ancestors }), { code: "EAGAIN" });
  assert.deepEqual(await readdir(f.root), []);
  await parent.forget();
});

test("native worker transport preserves trusted publication controls and revision authority", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const native = await f.open();
  const { createFilesystemHost, createFilesystemClient } = await import("../../../safe-bash/src/worker/filesystem.ts");
  const host = createFilesystemHost(native);
  const sources = new Map();
  let sequence = 0;
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal, id => sources.get(id)));
    receive?.(value); return value;
  }, source => { const id = ++sequence; sources.set(id, source); return { id, close: async () => { sources.delete(id); } }; });
  context.after(() => client.destroy());
  const original = await client.lookup(client.root, bytes("file"));
  assert.equal(original.attr.trustedMutations, true);
  assert.equal(original.attr.atomicPublication, false);
  const source = { async *[Symbol.asyncIterator]() { yield bytes("new"); } };
  await assert.rejects(client.publish(client.root, bytes("file"), source, { expected: original.attr.revision }), { code: "ENOTSUP" });
  const changed = await client.publish(client.root, bytes("file"), source, { trusted: true, expected: original.attr.revision });
  await assert.rejects(client.publish(client.root, bytes("file"), source, { trusted: true, expected: original.attr.revision }), { code: "EAGAIN" });
  assert.deepEqual(await readFuseFile(client, "/file"), bytes("new"));
  assert.equal(sources.size, 0);
  await client.forget(original.ino, 1); await client.forget(changed.ino, 1);
});

test("tar creates and extracts npm-shaped archives through native trusted host authority", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "source/package"), { recursive: true });
  await mkdir(join(f.root, "out"));
  await writeFile(join(f.root, "source/package/package.json"), '{"name":"fixture"}');
  await writeFile(join(f.root, "source/package/index.js"), "export default 42;");
  await symlink("index.js", join(f.root, "source/package/link.js"));
  await link(join(f.root, "source/package/index.js"), join(f.root, "source/package/copy.js"));
  const core = await f.open();
  const { createTarCommand } = await import("../../../safe-bash-command-tar/src/index.ts");
  for (const args of [["-czf", "archive.tgz", "-C", "source", "package"], ["-xzf", "archive.tgz", "-C", "out"], ["-xzf", "archive.tgz", "-C", "out"]]) {
    let stderr = "";
    const result = await createTarCommand().execute({ command: "tar", args, fs: core, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
    assert.equal(result.exitCode, 0, `${args.join(" ")}: ${stderr}`);
  }
  const { runSafeBashCli } = await import("../../../../src/cli/safe-bash-main.ts");
  let stderr = "";
  assert.equal(await runSafeBashCli(["-c", "tar -xzf archive.tgz -C out"], {
    workspaceRoot: f.root, cwd: f.root, homeDir: f.root,
    stdout() {}, stderr(chunk) { stderr += new TextDecoder().decode(chunk); },
  }), 0, stderr);
  assert.deepEqual(await readFuseFile(core, "/out/package/index.js"), bytes("export default 42;"));
  assert.deepEqual(await readFuseFile(core, "/out/package/link.js"), bytes("export default 42;"));
  assert.equal((await stat(join(f.root, "out/package/index.js"))).ino, (await stat(join(f.root, "out/package/copy.js"))).ino);
});

test("native guarded removal refuses unsupported atomic comparison before mutation", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "unchanged");
  await mkdir(join(f.root, "directory"));
  const core = await f.open();
  await assert.rejects(core.unlink(core.root, bytes("file"), { expected: {} }), { code: "ENOTSUP" });
  await assert.rejects(core.unlink(core.root, bytes("file"), { returnReceipt: true }), { code: "ENOTSUP" });
  await assert.rejects(core.rmdir(core.root, bytes("directory"), { expected: {} }), { code: "ENOTSUP" });
  await assert.rejects(core.rmdir(core.root, bytes("directory"), { returnReceipt: true }), { code: "ENOTSUP" });
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("unchanged"));
  assert.equal((await stat(join(f.root, "directory"))).isDirectory(), true);
  await core.unlink(core.root, bytes("file"));
  await core.rmdir(core.root, bytes("directory"));
  assert.deepEqual(await readdir(f.root), []);
});

async function fixture(context) {
  const root = await mkdtemp(join(process.cwd(), ".fuse-real-test-"));
  let core;
  context.after(async () => { try { await core?.destroy(); } finally { await rm(root, { recursive: true, force: true }); } });
  return { root, async open() { return core = await openRealFuseFileSystem(root); } };
}

test("native anonymous scratch remains private and survives retained parent replacement", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "scratch"));
  const core = await f.open();
  const parent = await core.lookup(core.root, bytes("scratch"));
  if (process.platform !== "linux") {
    await assert.rejects(core.createAnonymous(parent.ino, 0o600), { code: "ENOTSUP" });
    return;
  }
  await rename(join(f.root, "scratch"), join(f.root, "old"));
  await mkdir(join(f.root, "scratch"));
  const before = (await readdir(fdDirectory)).length;
  const file = await core.createAnonymous(parent.ino, 0o600);
  assert.equal(file.attr.nlink, 0n);
  assert.equal(file.attr.mode & 0o777, 0o600);
  await core.write(file.ino, file.fh, 0n, bytes("private"));
  assert.deepEqual(await readdir(join(f.root, "scratch")), []);
  assert.deepEqual(await readdir(join(f.root, "old")), []);
  await core.forget(file.ino, 1);
  assert.deepEqual(await core.read(file.ino, file.fh, 0n, 20), bytes("private"));
  await core.release(file.ino, file.fh);
  await assert.rejects(core.getattr(file.ino), { code: "EBADF" });
  assert.equal((await readdir(fdDirectory)).length, before);
});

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

test("Darwin lookup requires file access and retains search-only directory authority", { skip: process.platform !== "darwin" }, async context => {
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
  assert.deepEqual(await core.append(entry.ino, fh, bytes("!")), { count: 1, position: 9n });
  assert.deepEqual(await core.read(entry.ino, fh, 0n, 16), bytes("newginal!"));
  await core.setattr(entry.ino, { size: 3n, mode: 0o600, mtimeNs: 1234567890123456789n }, fh);
  assert.equal((await core.getattr(entry.ino, fh)).mtimeNs, 1234567890123456789n);
  await core.flush(entry.ino, fh);
  await core.fsync(entry.ino, fh, false);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("replacement"));
  await core.release(entry.ino, fh);
});

test("native retained directory paths follow renames without reopening old names", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, 'parent'));
  await mkdir(join(f.root, 'parent', 'child'));
  const core = await f.open();
  const parent = await core.lookup(core.root, bytes('parent'));
  const child = await core.lookup(parent.ino, bytes('child'));
  const dh = await core.opendir(child.ino);
  await core.forget(child.ino, 1);
  await rename(join(f.root, 'parent'), join(f.root, 'moved'));
  assert.deepEqual((await core.getpath(child.ino)).bytes(), bytes('/moved/child'));
  await rm(join(f.root, 'moved', 'child'), { recursive: true });
  await assert.rejects(core.getpath(child.ino), { code: 'ENOENT' });
  await core.releasedir(child.ino, dh);
});

test("native retained metadata exposes exact device, inode, block size and birthtime", async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "metadata");
  const expected = await stat(join(f.root, "file"), { bigint: true });
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino);
  await core.forget(entry.ino, 1);
  await unlink(join(f.root, "file"));
  const actual = await core.getattr(entry.ino, fh);
  assert.equal(actual.dev, expected.dev);
  assert.equal(actual.ino, expected.ino);
  assert.equal(actual.ioBlockSize, expected.blksize);
  assert.equal(actual.preferredIoBlockSize, expected.blksize);
  assert.equal(actual.rdevMajor, 0n);
  assert.equal(actual.rdevMinor, 0n);
  if (expected.birthtimeNs !== 0n) assert.equal(actual.birthtimeNs, expected.birthtimeNs);
  assert.equal(actual.nlink, 0n);
  assert.deepEqual(await core.fileInfo(entry.ino, fh), { seekable: true, appendPosition: true });
  assert.equal(await core.probeRead(entry.ino, fh), "ready");
  assert.equal(await core.seekEnd(entry.ino, fh), expected.size);
  await core.release(entry.ino, fh);
  await assert.rejects(core.fileInfo(entry.ino, fh), { code: "EBADF" });
  await assert.rejects(core.probeRead(entry.ino, fh), { code: "EBADF" });
  await assert.rejects(core.seekEnd(entry.ino, fh), { code: "EBADF" });
});

test("native append receipts retain each write's cursor across concurrent handles", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const first = await core.open(entry.ino, { access: "readwrite" });
  const second = await core.open(entry.ino, { access: "readwrite" });
  await core.forget(entry.ino, 1);
  await unlink(join(f.root, "file"));
  await writeFile(join(f.root, "file"), "replacement");
  const writes = Array.from({ length: 12 }, (_, index) => bytes(String(index).padStart(2, "0")));
  const receipts = await Promise.all(writes.map((data, index) => core.append(entry.ino, index % 2 ? first : second, data)));
  const content = await core.read(entry.ino, first, 0n, 100);
  assert.equal(content.length, 27);
  for (let index = 0; index < receipts.length; index++) {
    const { count, position } = receipts[index];
    assert.equal(count, writes[index].length);
    assert.equal(typeof position, "bigint");
    assert.deepEqual(content.subarray(Number(position) - count, Number(position)), writes[index]);
  }
  assert.equal(new Set(receipts.map(receipt => receipt.position)).size, writes.length);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("replacement"));
  await core.release(entry.ino, first);
  await core.release(entry.ino, second);
});

test("native append drains its handle queue and keeps receipts after cancellation", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const first = await core.open(entry.ino, { access: "readwrite" });
  const second = await core.open(entry.ino, { access: "readwrite" });
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realAppend;
  let resume, entered, calls = 0;
  const gate = new Promise(resolve => { resume = resolve; });
  const ready = new Promise(resolve => { entered = resolve; });
  const controller = new AbortController();
  binding.realAppend = async (...args) => {
    const index = calls++;
    const receipt = await original(...args);
    if (index === 0) { entered(); await gate; controller.abort("late cancellation"); }
    return receipt;
  };
  try {
    const one = core.append(entry.ino, first, bytes("a"), { signal: controller.signal });
    await ready;
    const two = core.append(entry.ino, first, bytes("bb"));
    assert.deepEqual(await core.append(entry.ino, second, bytes("ccc")), { count: 3, position: 7n });
    assert.equal(calls, 2, "the second append on the first handle must remain queued");
    let released = false;
    const closing = core.release(entry.ino, first).then(() => { released = true; });
    await Promise.resolve();
    assert.equal(released, false);
    resume();
    assert.deepEqual(await one, { count: 1, position: 4n });
    assert.deepEqual(await two, { count: 2, position: 9n });
    await closing;
    assert.deepEqual(await core.read(entry.ino, second, 0n, 20), bytes("oldacccbb"));
  } finally { resume(); binding.realAppend = original; }
});

test("native append keeps settled bytes when cursor observation is unavailable", { skip: process.platform !== "linux" }, async context => {
  const f = await fixture(context);
  await writeFile(join(f.root, "file"), "old");
  const core = await f.open();
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "readwrite" });
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), original = binding.realAppend;
  binding.realAppend = async (...args) => {
    const receipt = await original(...args);
    delete receipt.position;
    return receipt;
  };
  try {
    assert.deepEqual(await core.append(entry.ino, fh, bytes("!")), { count: 1 });
    assert.deepEqual(await core.read(entry.ino, fh, 0n, 10), bytes("old!"));
  } finally { binding.realAppend = original; }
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

test("Darwin writes and appends through retained native inodes", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const core = await f.open();
  const file = await core.create(core.root, bytes("file"), { flag: "wx" });
  await core.write(file.ino, file.fh, 0n, bytes("data"));
  await core.release(file.ino, file.fh);
  await rename(join(f.root, "file"), join(f.root, "moved"));
  await writeFile(join(f.root, "file"), "foreign");
  const first = await core.open(file.ino, { access: "write" });
  const second = await core.open(file.ino, { access: "write" });
  const receipts = await Promise.all([
    core.append(file.ino, first, bytes("a")),
    core.append(file.ino, second, bytes("b")),
  ]);
  assert.deepEqual(receipts.map(receipt => receipt.position).sort(), [5n, 6n]);
  await core.write(file.ino, first, 0n, bytes("D"));
  await core.release(file.ino, first); await core.release(file.ino, second);
  const reader = await core.open(file.ino);
  const content = new TextDecoder().decode(await core.read(file.ino, reader, 0n, 6));
  assert.ok(content === "Dataab" || content === "Databa");
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("foreign"));
  await core.release(file.ino, reader);
  await core.forget(file.ino, 1);
});

for (const mounted of [false, true]) for (const named of [false, true]) {
  test(`patch preserves trusted native host publication, mounted=${mounted}, named=${named}`, async context => {
    const f = await fixture(context);
    await mkdir(join(f.root, "work"));
    await writeFile(join(f.root, "work/target"), "old\n");
    await chmod(join(f.root, "work/target"), 0o640);
    const patch = "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";
    await writeFile(join(f.root, "work/change.diff"), patch);
    const native = await f.open();
    let fs = native, cwd = "/work";
    if (mounted) {
      const { createMemoryFileSystem } = await import("../../src/fs/memory/index.ts");
      const { createMountFuseFileSystem } = await import("../../src/fs/mount/fuse.ts");
      const outer = createMemoryFileSystem();
      fs = createMountFuseFileSystem([{ path: "/", core: outer.fuse, readOnly: false }, { path: "/host", core: native, readOnly: false }]);
      cwd = "/host/work";
      context.after(async () => { await fs.destroy(); await outer.fuse.destroy(); });
    }
    const { createPatchCommand } = await import("../../../safe-bash-command-patch/src/index.ts");
    let stderr = "";
    const result = await createPatchCommand().execute({ command: "patch", args: named ? ["-i", "change.diff"] : [], fs, cwd, env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { if (!named) yield bytes(patch); } },
      stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(native, "/work/target"), bytes("new\n"));
    assert.equal((await stat(join(f.root, "work/target"))).mode & 0o777, 0o640);
    assert.deepEqual((await readdir(join(f.root, "work"))).sort(), ["change.diff", "target"]);
    const creation = "--- /dev/null\n+++ newdir/target\n@@ -0,0 +1 @@\n+created\n";
    for (const reverse of [false, true]) {
      const changed = await createPatchCommand().execute({ command: "patch", args: ["-p0", ...(reverse ? ["-R"] : [])], fs, cwd, env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield bytes(creation); } },
        stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
      assert.equal(changed.exitCode, 0, stderr);
      if (!reverse) assert.deepEqual(await readFuseFile(native, "/work/newdir/target"), bytes("created\n"));
    }
    assert.deepEqual((await readdir(join(f.root, "work"))).sort(), ["change.diff", "target"]);
  });
}

test("trusted native publication retains followed symlink guards", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "target"));
  await symlink("target", join(f.root, "alias"));
  const core = await f.open();
  const { resolveFuseParent } = await import("../../src/fs/fuse-path-mutations.ts");
  const parent = await resolveFuseParent(core, "/alias/file");
  const published = await core.publish(parent.ino, parent.name, { async *[Symbol.asyncIterator]() { yield bytes("new"); } },
    { trusted: true, expected: null, ancestors: parent.ancestors });
  assert.deepEqual(await readFuseFile(core, "/target/file"), bytes("new"));
  await assert.rejects(core.publish(parent.ino, bytes("refused"), { async *[Symbol.asyncIterator]() {
    await unlink(join(f.root, "alias"));
    await symlink("target", join(f.root, "alias"));
    yield bytes("wrong");
  } }, { trusted: true, expected: null, ancestors: parent.ancestors }), { code: "EAGAIN" });
  assert.deepEqual(await readdir(join(f.root, "target")), ["file"]);
  await core.forget(published.ino, 1); await parent.forget();
});

test("Darwin lookup retains write-only authority and open rechecks deny-write ACLs", { skip: process.platform !== "darwin" }, async context => {
  const f = await fixture(context);
  const path = join(f.root, "file");
  await writeFile(path, "old");
  await chmod(path, 0o200);
  const core = await f.open();
  const file = await core.lookup(core.root, bytes("file"));
  const writer = await core.open(file.ino, { access: "write" });
  await core.write(file.ino, writer, 0n, bytes("new"));
  await core.release(file.ino, writer);
  execFileSync("/bin/chmod", ["+a", `user:${userInfo().username} deny write`, path]);
  try { await assert.rejects(core.open(file.ino, { access: "write" }), { code: "EACCES" }); }
  finally { execFileSync("/bin/chmod", ["-N", path]); await chmod(path, 0o600); }
  await core.forget(file.ino, 1);
  assert.deepEqual(await readFuseFile(core, "/file"), bytes("new"));
});

test("native publication preserves a committed receipt when destruction begins after rename", async context => {
  const f = await fixture(context);
  const core = await f.open();
  const { loadBinding } = await import("../../dist/native/fs-seek/loader.mjs");
  const binding = await loadBinding(), renameNative = binding.realRename;
  let destroying;
  binding.realRename = async (...args) => {
    const result = await renameNative(...args);
    if (!result.errno) destroying = core.destroy();
    return result;
  };
  context.after(() => { binding.realRename = renameNative; });
  const receipt = await core.publish(core.root, bytes("file"), { async *[Symbol.asyncIterator]() { yield bytes("done"); } }, { trusted: true, expected: null });
  assert.equal(receipt.attr.size, 4n);
  await destroying;
  assert.equal((await stat(join(f.root, "file"))).size, 4);
});

test("patch trusted native staging rejects changed ancestry and cleans only its retained stage", async context => {
  const f = await fixture(context);
  await mkdir(join(f.root, "work"));
  await writeFile(join(f.root, "work/target"), "old\n");
  const native = await f.open(), publish = native.publish.bind(native);
  const fs = new Proxy(native, { get(target, key) {
    if (key === "publish") return async (parent, name, source, controls) => publish(parent, name, { async *[Symbol.asyncIterator]() {
      yield* source;
      await rename(join(f.root, "work"), join(f.root, "retained"));
      await mkdir(join(f.root, "work"));
      await writeFile(join(f.root, "work/target"), "foreign\n");
    } }, controls);
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const { createPatchCommand } = await import("../../../safe-bash-command-patch/src/index.ts");
  let stderr = "";
  const result = await createPatchCommand().execute({ command: "patch", args: [], fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield bytes("--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n"); } },
    stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
  assert.equal(result.exitCode, 2, stderr);
  assert.match(stderr, /EAGAIN/);
  assert.deepEqual(await readFuseFile(native, "/retained/target"), bytes("old\n"));
  assert.deepEqual(await readFuseFile(native, "/work/target"), bytes("foreign\n"));
  assert.deepEqual(await readdir(join(f.root, "retained")), ["target"]);
  assert.deepEqual(await readdir(join(f.root, "work")), ["target"]);
});
