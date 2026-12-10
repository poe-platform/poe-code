import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseRevision } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

test("guarded metadata rejects same-size content changes without mutating the file", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", bytes("before"));
    const file = await fs.lookup(fs.root, bytes("file"));
    const reader = await fs.open(file.ino, { access: "read" });
    const before = await fs.getattr(file.ino, reader);
    assert.ok(before.revision);
    await fs.read(file.ino, reader, 0n, 6);
    assert.equal((await fs.getattr(file.ino, reader, { expected: before.revision })).size, 6n);
    await writeFuseFile(fs, "/file", bytes("after!"));
    await fs.setattr!(file.ino, { mtimeNs: before.mtimeNs! });
    const after = await fs.getattr(file.ino, reader);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeNs, before.mtimeNs);
    await assert.rejects(fs.getattr(file.ino, reader, { expected: before.revision }), { code: "EAGAIN" });
    assert.deepEqual(await fs.getattr(file.ino, reader), after);
    assert.deepEqual(await fs.read(file.ino, reader, 0n, 6), bytes("after!"));
  } finally { await fs.destroy(); }
});

test("guarded metadata keeps receipt ownership separate from inode and handle validity", async () => {
  const fs = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", bytes("same"));
    await writeFuseFile(fs, "/other", bytes("same"));
    await writeFuseFile(other, "/file", bytes("same"));
    const file = await fs.lookup(fs.root, bytes("file"));
    const sibling = await fs.lookup(fs.root, bytes("other"));
    const foreign = await other.lookup(other.root, bytes("file"));
    assert.ok(file.attr.revision && sibling.attr.revision && foreign.attr.revision);
    const fh = await fs.open(file.ino, { access: "read" });
    for (const expected of [sibling.attr.revision, foreign.attr.revision, {} as FuseRevision]) {
      await assert.rejects(fs.getattr(file.ino, fh, { expected }), { code: "EAGAIN" });
    }
    await assert.rejects(fs.getattr(sibling.ino, fh, { expected: file.attr.revision }), { code: "EBADF" });
    await fs.release(file.ino, fh);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: file.attr.revision }), { code: "EBADF" });
  } finally { await fs.destroy(); await other.destroy(); }
});

test("guarded metadata observes a snapshot rather than the changed or unlinked live inode", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", bytes("before"));
    const file = await fs.lookup(fs.root, bytes("file"));
    const snapshot = await fs.openSnapshot!(file.ino);
    const before = await fs.getattr(file.ino, snapshot);
    assert.ok(before.revision);
    await writeFuseFile(fs, "/file", bytes("after!"));
    await assert.rejects(fs.getattr(file.ino, undefined, { expected: before.revision }), { code: "EAGAIN" });
    assert.deepEqual(await fs.getattr(file.ino, snapshot, { expected: before.revision }), before);
    await fs.unlink!(fs.root, bytes("file"));
    await fs.forget(file.ino, 1);
    assert.deepEqual(await fs.getattr(file.ino, snapshot, { expected: before.revision }), before);
    assert.deepEqual(await fs.read(file.ino, snapshot, 0n, 6), bytes("before"));
  } finally { await fs.destroy(); }
});

test("guarded metadata supports anonymous handles after their lookup reference is forgotten", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const file = await fs.createAnonymous!(fs.root, 0o600);
    await fs.write!(file.ino, file.fh, 0n, bytes("sealed"));
    const sealed = await fs.getattr(file.ino, file.fh);
    assert.ok(sealed.revision);
    await fs.forget(file.ino, 1);
    assert.equal((await fs.getattr(file.ino, file.fh, { expected: sealed.revision })).nlink, 0n);
    await fs.write!(file.ino, file.fh, 0n, bytes("mutate"));
    await assert.rejects(fs.getattr(file.ino, file.fh, { expected: sealed.revision }), { code: "EAGAIN" });
  } finally { await fs.destroy(); }
});

for (const reason of [false, 0, "", null]) test(`guarded metadata preserves cancellation ${JSON.stringify(reason)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const file = await fs.createAnonymous!(fs.root, 0o600);
    assert.ok(file.attr.revision);
    await fs.write!(file.ino, file.fh, 0n, bytes("changed"));
    await assert.rejects(fs.getattr(file.ino, file.fh, { expected: file.attr.revision, signal: AbortSignal.abort(reason) }), error => Object.is(error, reason));
  } finally { await fs.destroy(); }
});
