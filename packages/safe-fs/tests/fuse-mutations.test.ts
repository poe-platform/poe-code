import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { toByteSource } from "../src/contracts/io.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { scopeFileSystem } from "../src/fs/scoped.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { ReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const code = (value: string) => (error: unknown) => (error as { code?: string })?.code === value;

test("FUSE writes retain the opened inode across forget, rename, unlink and replacement", async () => {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/file", bytes("original"));
  const core = fs.fuse!;
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "readwrite" });
  await core.forget(entry.ino, 1);
  await fs.rename("/file", "/moved");
  await fs.unlink("/moved");
  await fs.writeFile("/file", bytes("replacement"));
  assert.equal(await core.write!(entry.ino, fh, 0n, bytes("new")), 3);
  assert.deepEqual(await core.append!(entry.ino, fh, bytes("!")), { count: 1, position: 9n });
  await core.setattr!(entry.ino, { size: 4n }, fh);
  assert.equal(text(await core.read(entry.ino, fh, 0n, 32)), "newg");
  assert.equal(text(await fs.readFile("/file")), "replacement");
  assert.equal((await core.getattr(entry.ino, fh)).nlink, 0n);
  await core.flush!(entry.ino, fh);
  await core.fsync!(entry.ino, fh, false);
  await core.release(entry.ino, fh);
  await assert.rejects(core.write!(entry.ino, fh, 0n, bytes("bad")), code("EBADF"));
  await core.destroy();
});

test("FUSE handles capture access and refuse wrong-owner writes without effects", async () => {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/file", bytes("a"));
  await fs.writeFile("/other", bytes("b"));
  const core = fs.fuse!;
  const entry = await core.lookup(core.root, bytes("file"));
  const other = await core.lookup(core.root, bytes("other"));
  const reader = await core.open(entry.ino);
  const writer = await core.open(entry.ino, { access: "write" });
  await assert.rejects(core.write!(entry.ino, reader, 0n, bytes("x")), code("EBADF"));
  await assert.rejects(core.read(entry.ino, writer, 0n, 1), code("EBADF"));
  await assert.rejects(core.write!(other.ino, writer, 0n, bytes("x")), code("EBADF"));
  await fs.chmod("/file", 0);
  assert.deepEqual(await core.append!(entry.ino, writer, bytes("c")), { count: 1, position: 2n });
  assert.equal(text(await core.read(entry.ino, reader, 0n, 10)), "ac");
  await core.destroy();
});

test("FUSE writes and resize enforce memory limits before mutation", async () => {
  const fs = new MemoryFileSystem({ maxFileBytes: 4 });
  await fs.writeFile("/file", bytes("abc"));
  const core = fs.fuse!;
  const entry = await core.lookup(core.root, bytes("file"));
  const fh = await core.open(entry.ino, { access: "readwrite" });
  await assert.rejects(core.append!(entry.ino, fh, bytes("de")), code("EFBIG"));
  await assert.rejects(core.setattr!(entry.ino, { size: 5n, mode: 0 }, fh), code("EFBIG"));
  await assert.rejects(core.write!(entry.ino, fh, -1n, bytes("x")), code("EINVAL"));
  assert.equal(text(await core.read(entry.ino, fh, 0n, 4)), "abc");
  assert.equal((await core.getattr(entry.ino, fh)).mode! & 0o777, 0o666);
  await core.destroy();
});

for (const wrapper of ["scope", "mount", "readonly"] as const) {
  test(`${wrapper} FUSE view owns mutation handles and enforces policy`, async () => {
    const fs = new MemoryFileSystem();
    await fs.writeFile("/file", bytes("a"));
    const backing = fs.fuse!;
    const core = wrapper === "scope" ? scopeFileSystem(fs, () => {}, new AbortController().signal).fuse!
      : wrapper === "readonly" ? new ReadOnlyFileSystem(fs).fuse!
      : createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
    const entry = await core.lookup(core.root, bytes("file"));
    if (wrapper === "readonly") {
      await assert.rejects(core.setattr!(entry.ino, { mode: 0 }), code("EROFS"));
      await assert.rejects(core.open(entry.ino, { access: "write" }), code("EROFS"));
      const fh = await core.open(entry.ino);
      await core.flush!(entry.ino, fh);
      await core.fsync!(entry.ino, fh, true);
      await core.release(entry.ino, fh);
    } else {
      const fh = await core.open(entry.ino, { access: "readwrite" });
      assert.deepEqual(await core.append!(entry.ino, fh, bytes("b")), { count: 1, position: 2n });
      await core.setattr!(entry.ino, { size: 1n }, fh);
      assert.equal(await core.write!(entry.ino, fh, 0n, bytes("c")), 1);
      await core.flush!(entry.ino, fh);
      await core.fsync!(entry.ino, fh, true);
      assert.equal(text(await core.read(entry.ino, fh, 0n, 8)), "c");
      await core.release(entry.ino, fh);
    }
    await core.destroy();
    await assert.rejects(core.setattr!(entry.ino, { mode: 0 }), code("EBADF"));
    assert.equal((await backing.getattr(backing.root)).type, "directory");
    await backing.destroy();
  });
}

for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
 test(`${wrapper} FUSE namespace mutations use the retained parent and return independent references`, async () => {
  const fs = new MemoryFileSystem();
  const core = wrapper === "scope" ? scopeFileSystem(fs, () => {}, new AbortController().signal).fuse!
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: fs.fuse!, readOnly: false }]) : wrapper === "devices" ? createDeviceFuseFileSystem(fs.fuse!) : fs.fuse!;
  const dir = await core.mkdir!(core.root, bytes("dir"), 0o755);
  const created = await core.create!(dir.ino, bytes("file"), { flag: "wx", access: "readwrite" });
  assert.equal(created.creation, "created");
  await core.write!(created.ino, created.fh, 0n, bytes("original"));
  await fs.rename("/dir", "/moved");
  await fs.mkdir("/dir");
  const linked = await core.link!(created.ino, dir.ino, bytes("alias"));
  assert.equal(linked.ino, created.ino);
  await core.rename!(dir.ino, bytes("file"), dir.ino, bytes("renamed"));
  await core.unlink!(dir.ino, bytes("renamed"));
  await core.unlink!(dir.ino, bytes("alias"));
  await core.forget(created.ino, 2);
  assert.equal(text(await core.read(created.ino, created.fh, 0n, 32)), "original");
  await core.release(created.ino, created.fh);
  await core.rmdir!(core.root, bytes("moved"));
  await core.forget(dir.ino, 1);
  assert.deepEqual(await fs.readdir("/dir"), []);
  await core.destroy();
});

test(`${wrapper} FUSE conditional publication compares revisions at commit and preserves old handles`, async () => {
  const fs = new MemoryFileSystem();
  const core = wrapper === "scope" ? scopeFileSystem(fs, () => {}, new AbortController().signal).fuse!
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: fs.fuse!, readOnly: false }]) : wrapper === "devices" ? createDeviceFuseFileSystem(fs.fuse!) : fs.fuse!;
  const first = await core.publish!(core.root, bytes("file"), toByteSource("old"), { expected: null });
  const fh = await core.open(first.ino);
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const pending = core.publish!(core.root, bytes("file"), (async function* () {
    yield bytes("partial");
    await gate;
    yield bytes("rest");
  })(), { expected: first.attr.revision! });
  const next = await core.publish!(core.root, bytes("file"), toByteSource("new"), { expected: first.attr.revision! });
  resume();
  await assert.rejects(pending, code("EAGAIN"));
  assert.notEqual(next.ino, first.ino);
  assert.equal(text(await fs.readFile("/file")), "new");
  assert.equal(text(await core.read(first.ino, fh, 0n, 32)), "old");
  await assert.rejects(core.publish!(core.root, bytes("file"), toByteSource("oops"), { expected: null }), code("EEXIST"));
  await assert.rejects(core.publish!(core.root, bytes("file"), (async function* () {
    yield bytes("partial");
    throw new Error("producer failed");
  })(), { expected: next.attr.revision! }), /producer failed/);
  assert.equal(text(await fs.readFile("/file")), "new");
  await core.destroy();
});

}

test("inode chmod revokes cached descendant fast writes", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/a/b", { recursive: true });
  fs.writeMemoryFileFast("/a/b/file", bytes("x"), true, 0o666);
  fs.writeMemoryFileFast("/a/b/file", bytes("x"), true, 0o666);
  const core = fs.fuse!;
  const dir = await core.lookup(core.root, bytes("a"));
  await core.setattr!(dir.ino, { mode: 0 });
  assert.throws(() => fs.writeMemoryFileFast("/a/b/file", bytes("x"), true, 0o666), code("EACCES"));
  await core.destroy();
});

test.each(["memory", "devices", "scoped"] as const)("%s publication cancellation on destroy retires a stalled producer and its staging", async wrapper => {
  const fs = new MemoryFileSystem();
  const backing = fs.fuse!;
  const core = wrapper === "memory" ? backing : wrapper === "devices" ? createDeviceFuseFileSystem(backing)
    : scopeFuseFileSystem(backing, () => {}, new AbortController().signal);
  let ready!: () => void;
  const entered = new Promise<void>(resolve => { ready = resolve; });
  let returned = false;
  const source = {
    [Symbol.asyncIterator]() {
      return {
        next() { ready(); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { returned = true; return { done: true as const, value: undefined }; },
      };
    },
  };
  const publishing = core.publish!(core.root, bytes("file"), source, { expected: null });
  const rejected = assert.rejects(publishing, code("EBADF"));
  await entered;
  await core.destroy();
  await rejected;
  assert.equal(returned, true);
  await assert.rejects(fs.stat("/file"), code("ENOENT"));
  if (core !== backing) await backing.destroy();
});

test("publication obeys creation masks and preserves replaced hardlink timestamps", async () => {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/file", bytes("old"));
  await fs.link("/file", "/alias");
  await fs.utimes("/alias", 1000, 1000);
  const core = scopeFileSystem(fs, () => {}, new AbortController().signal, undefined, { creationMask: 0o077 }).fuse!;
  const entry = await core.lookup(core.root, bytes("file"));
  const next = await core.publish!(core.root, bytes("file"), toByteSource("new"), { expected: entry.attr.revision! });
  assert.equal(next.attr.mode! & 0o777, 0o600);
  assert.equal((await fs.stat("/alias")).mtimeMs, 1000);
  await core.destroy();
});

test("create of an existing file needs search but not parent write permission", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/dir");
  await fs.writeFile("/dir/file", bytes("old"));
  await fs.chmod("/dir", 0o555);
  const core = fs.fuse!;
  const dir = await core.lookup(core.root, bytes("dir"));
  const entry = await core.create!(dir.ino, bytes("file"), { flag: "a", access: "write" });
  assert.equal(entry.creation, "opened");
  await assert.rejects(core.create!(dir.ino, bytes("new"), { flag: "a" }), code("EACCES"));
  await core.destroy();
});

test("shared write traversal creates dangling symlink targets inside the retained root", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/root");
  await fs.symlink("/target", "/root/link");
  await fs.writeFile("/target", bytes("outside"));
  const core = fs.fuse!;
  const root = await core.lookup(core.root, bytes("root"));
  await writeFuseFile(core, "/link", bytes("inside"), { root: root.ino });
  assert.equal(text(await fs.readFile("/root/target")), "inside");
  assert.equal(text(await fs.readFile("/target")), "outside");
  await writeFuseFile(core, "/root/link", bytes("!"), { flag: "a" });
  assert.equal(text(await readFuseFile(core, "/target")), "outside!");
  await assert.rejects(writeFuseFile(core, "/root/link", bytes("bad"), { flag: "wx" }), code("EEXIST"));
  await assert.rejects(writeFuseFile(core, "/missing/", bytes("bad")), code("ENOENT"));
  await assert.rejects(fs.stat("/missing"), code("ENOENT"));
  await core.destroy();
});

for (const cleanup of [new Error("cleanup"), undefined, null, false, 0, ""]) test(`publication preserves the producer failure and retires every allocation after cleanup error ${String(cleanup)}`, async () => {
  const fs = new MemoryFileSystem();
  const core = fs.fuse!;
  const ledger = Reflect.get(fs, "ledger");
  const original = ledger.release.bind(ledger);
  const primary = new Error("producer");
  let released = 0;
  ledger.release = (size: number, units: number) => {
    original(size, units);
    if (size === 3 && units === 0 && ++released === 1) throw cleanup;
  };
  await assert.rejects(core.publish!(core.root, bytes("file"), (async function* () {
    yield bytes("abc"); yield bytes("def"); throw primary;
  })(), { expected: null }), error => error === primary);
  assert.equal(released, 2);
  await assert.rejects(core.destroy(), error => error === cleanup);
});

test("write traversal forgets its references when handle cleanup throws synchronously", async () => {
  const fs = new MemoryFileSystem();
  const core = fs.fuse!;
  const release = core.release.bind(core), forget = core.forget.bind(core);
  const cleanup = new Error("release failed after transfer");
  let forgotten = 0;
  core.release = (ino, fh) => { void release(ino, fh); throw cleanup; };
  core.forget = async (ino, count) => { forgotten += count; await forget(ino, count); };
  await assert.rejects(writeFuseFile(core, "/file", bytes("written")), error => error === cleanup);
  assert.equal(forgotten, 1);
  await core.destroy();
});
