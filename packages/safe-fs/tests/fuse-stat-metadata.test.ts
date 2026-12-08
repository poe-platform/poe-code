import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
  test(`${wrapper} preserves native bigint metadata and birthtime on the retained inode`, async () => {
    const memory = new MemoryFileSystem();
    await memory.writeFile("/file", bytes("old"));
    await memory.link("/file", "/alias");
    const backing = memory.fuse!;
    const core = wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
      : wrapper === "devices" ? createDeviceFuseFileSystem(backing) : backing;
    try {
      const entry = await core.lookup(core.root, bytes("file"));
      const alias = await core.lookup(core.root, bytes("alias"));
      const fh = await core.open(entry.ino);
      const attr = await core.getattr(entry.ino, fh);
      assert.equal(typeof attr.ino, "bigint");
      assert.equal(attr.ino, alias.attr.ino);
      assert.equal(attr.dev, 0n);
      assert.equal(typeof attr.identityDomain, "object");
      assert.equal(attr.identityDomain, alias.attr.identityDomain);
      assert.equal(attr.permissions, true);
      assert.equal(attr.filesystemType, "memory");
      assert.equal(attr.ioBlockSize, 65536n);
      assert.equal(attr.preferredIoBlockSize, 4096n);
      assert.equal(attr.uid, 0);
      assert.equal(attr.gid, 0);
      assert.equal(attr.nlink, 2n);
      assert.equal(typeof attr.birthtimeNs, "bigint");
      assert.equal(attr.birthtimeNs, attr.atimeNs);
      await memory.unlink("/file");
      await memory.unlink("/alias");
      await memory.writeFile("/file", bytes("replacement"));
      const retained = await core.getattr(entry.ino, fh);
      assert.equal(retained.ino, attr.ino);
      assert.equal(retained.birthtimeNs, attr.birthtimeNs);
      assert.equal(retained.nlink, 0n);
    } finally { await core.destroy(); if (core !== backing) await backing.destroy(); }
  });
}

test("native memory directory metadata counts live child directories", async () => {
  const memory = new MemoryFileSystem();
  const core = memory.fuse!;
  try {
    assert.equal((await core.getattr(core.root)).nlink, 2n);
    await memory.mkdir("/child");
    await memory.writeFile("/file", bytes("x"));
    assert.equal((await core.getattr(core.root)).nlink, 3n);
    await memory.rmdir("/child");
    assert.equal((await core.getattr(core.root)).nlink, 2n);
  } finally { await core.destroy(); }
});

test("independent memory stores have distinct display identity domains", async () => {
  const first = new MemoryFileSystem().fuse!;
  const second = new MemoryFileSystem().fuse!;
  try {
    assert.notEqual((await first.getattr(first.root)).identityDomain, (await second.getattr(second.root)).identityDomain);
  } finally { await first.destroy(); await second.destroy(); }
});

test("native memory timestamps retain supported fractional milliseconds without rounding extra precision", async () => {
  const memory = new MemoryFileSystem();
  const core = memory.fuse!;
  try {
    const file = await core.create!(core.root, bytes("file"), { flag: "wx" });
    await memory.utimes("/file", 123.456789, -456.789123);
    const original = await core.getattr(file.ino, file.fh);
    assert.equal(original.atimeNs, 123456789n);
    assert.equal(original.mtimeNs, -456789123n);
    const changed = await core.setattr!(file.ino, { atimeNs: -123456789n, mtimeNs: 456789123n }, file.fh);
    assert.equal(changed.atimeNs, -123456789n);
    assert.equal(changed.mtimeNs, 456789123n);
    await assert.rejects(core.setattr!(file.ino, { mode: 0, mtimeNs: 1700000000000000001n }, file.fh), { code: "ENOTSUP" });
    const unchanged = await core.getattr(file.ino, file.fh);
    assert.equal(unchanged.mode, changed.mode);
    assert.equal(unchanged.mtimeNs, changed.mtimeNs);
  } finally { await core.destroy(); }
});
