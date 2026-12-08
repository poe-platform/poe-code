import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { linkFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
  test(`${wrapper} atomic publication preserves requested hardlink identity and metadata`, async () => {
    const memory = new MemoryFileSystem(), backing = memory.fuse!;
    const fs = wrapper === "memory" ? backing : wrapper === "scope"
      ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
      : createDeviceFuseFileSystem(backing);
    await writeFuseFile(fs, "/file", bytes("before"));
    await linkFusePath(fs, "/file", "/alias");
    const original = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(original.ino);
    const published = await fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), {
      expected: original.attr.revision!, preserveIdentity: true, mode: 0o640, atimeNs: 123456789n, mtimeNs: 987654321n,
    });
    assert.equal(published.ino, original.ino);
    assert.equal(published.attr.atimeNs, 123456789n);
    assert.equal(published.attr.mtimeNs, 987654321n);
    assert.equal(published.attr.mode! & 0o777, 0o640);
    assert.deepEqual(await fs.read(original.ino, fh, 0n, 20), bytes("after"));
    assert.deepEqual(await readFuseFile(fs, "/alias"), bytes("after"));
    await fs.release(original.ino, fh);
    await fs.forget(original.ino, 1);
    await fs.forget(published.ino, 1);
    await fs.destroy();
    if (fs !== backing) await backing.destroy();
  });

  test(`${wrapper} symlink publication compares the final entry and retains replaced handles`, async () => {
    const memory = new MemoryFileSystem(), backing = memory.fuse!;
    const fs = wrapper === "memory" ? backing : wrapper === "scope"
      ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
      : createDeviceFuseFileSystem(backing);
    await writeFuseFile(fs, "/file", bytes("before"));
    const original = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(original.ino);
    const published = await fs.publishSymlink!(fs.root, bytes("file"), bytes("target"), { expected: original.attr.revision!, mtimeNs: 123456789n });
    assert.equal(published.attr.type, "symlink");
    assert.equal(published.attr.mtimeNs, 123456789n);
    assert.deepEqual(await fs.readlink(published.ino), bytes("target"));
    assert.deepEqual(await fs.read(original.ino, fh, 0n, 20), bytes("before"));
    await assert.rejects(fs.publishSymlink!(fs.root, bytes("file"), bytes("wrong"), { expected: original.attr.revision! }), code("EAGAIN"));
    assert.deepEqual(await fs.readlink(published.ino), bytes("target"));
    await fs.release(original.ino, fh);
    await fs.forget(original.ino, 1);
    await fs.forget(published.ino, 1);
    await fs.destroy();
    if (fs !== backing) await backing.destroy();
  });
}

test("invalid publication metadata refuses producer acquisition and preserves bytes", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  await writeFuseFile(fs, "/file", bytes("before"));
  const original = await fs.lookup(fs.root, bytes("file"));
  let acquired = false;
  const source = { [Symbol.asyncIterator]() { acquired = true; return (async function* () { yield bytes("wrong"); })(); } };
  await assert.rejects(fs.publish!(fs.root, bytes("file"), source, { expected: original.attr.revision!, mtimeNs: 1n << 100n }), code("ENOTSUP"));
  assert.equal(acquired, false);
  assert.deepEqual(await readFuseFile(fs, "/file"), bytes("before"));
  await fs.forget(original.ino, 1);
  await fs.destroy();
});

for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
  test(`${wrapper} publication atomically preserves the original inode as backup`, async () => {
    const backing = new MemoryFileSystem().fuse!;
    const fs = wrapper === "memory" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]) : createDeviceFuseFileSystem(backing);
    await writeFuseFile(fs, "/file", bytes("before"));
    await linkFusePath(fs, "/file", "/alias");
    const original = await fs.lookup(fs.root, bytes("file"));
    const published = await fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), {
      expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null },
    });
    const backup = await fs.lookup(fs.root, bytes("backup"));
    assert.equal(backup.ino, original.ino);
    assert.equal(backup.attr.nlink, 2n);
    assert.notEqual(published.ino, original.ino);
    assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("before"));
    assert.deepEqual(await readFuseFile(fs, "/alias"), bytes("before"));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("after"));
    await fs.forget(original.ino, 1); await fs.forget(backup.ino, 1); await fs.forget(published.ino, 1);
    await fs.destroy(); if (fs !== backing) await backing.destroy();
  });
}

test("stale backup refuses the entire publication after producer mutation", async () => {
  const fs = new MemoryFileSystem().fuse!;
  await writeFuseFile(fs, "/file", bytes("before"));
  const original = await fs.lookup(fs.root, bytes("file"));
  const source = (async function* () { await writeFuseFile(fs, "/backup", bytes("racer")); yield bytes("after"); })();
  await assert.rejects(fs.publish!(fs.root, bytes("file"), source, {
    expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null },
  }), { code: "EEXIST" });
  assert.deepEqual(await readFuseFile(fs, "/file"), bytes("before"));
  assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("racer"));
  await fs.forget(original.ino, 1); await fs.destroy();
});
