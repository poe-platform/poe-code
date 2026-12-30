import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

test("memory whole-file reads own their bytes without allocating file storage or handles", async () => {
  let retained = 0, allocations = 0;
  const fs = createMemoryFuseFileSystem({}, { reserve(bytes) {
    retained += bytes; allocations++;
    return () => { retained -= bytes; };
  } });
  const input = new Uint8Array(2 * 1024 * 1024 + 1).fill(7);
  await writeFuseFile(fs, "/file", input);
  const entry = await resolveFusePath(fs, "/file");
  try {
    const before = [retained, allocations];
    fs.open = async () => { throw new Error("unexpected handle"); };
    fs.openSnapshot = async () => { throw new Error("unexpected snapshot"); };
    fs.read = async () => { throw new Error("unexpected chunk read"); };
    const direct = await fs.readAll!(entry.ino, input.length);
    const actual = await readFuseFile(fs, "/file");
    assert.deepEqual(direct, input);
    assert.deepEqual(actual, input);
    direct[0] = 9;
    actual[1] = 9;
    assert.deepEqual(await fs.readAll!(entry.ino, Infinity), input);
    assert.deepEqual([retained, allocations], before);
  } finally { await entry.forget(); await fs.destroy!(); }
  assert.equal(retained, 0);
});

test("memory whole-file reads check bounds, permissions, cancellation and inode ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3));
  const entry = await resolveFusePath(fs, "/file");
  const copy = vi.spyOn(Uint8Array.prototype, "slice");
  try {
    for (const maxBytes of [-1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(fs.readAll!(entry.ino, maxBytes), { code: "EINVAL" });
    }
    await assert.rejects(fs.readAll!(entry.ino, 2), { code: "EFBIG" });
    await assert.rejects(fs.readAll!(fs.root, Infinity), { code: "ENOTSUP" });
    const reason = new Error("cancelled");
    await assert.rejects(fs.readAll!(entry.ino, Infinity, { signal: AbortSignal.abort(reason) }), error => error === reason);
    await fs.setattr!(entry.ino, { mode: 0o200 });
    await assert.rejects(fs.readAll!(entry.ino, Infinity), { code: "EACCES" });
    assert.equal(copy.mock.calls.length, 0);
  } finally { copy.mockRestore(); await entry.forget(); }
  await assert.rejects(fs.readAll!(entry.ino, Infinity), { code: "EBADF" });
  await fs.destroy!();
});

test("memory whole-file reads respect quota byte admission before copying", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3));
  const quota = createQuotaFuseFileSystem(fs, { maxFileBytes: 2 });
  const entry = await resolveFusePath(quota, "/file");
  const copy = vi.spyOn(Uint8Array.prototype, "slice");
  try {
    await assert.rejects(quota.readAll!(entry.ino, Infinity), { code: "EFBIG" });
    assert.equal(copy.mock.calls.length, 0);
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(1, 2, 3));
  } finally { copy.mockRestore(); await entry.forget(); await quota.destroy!(); await fs.destroy!(); }
});

for (const reason of [undefined, null, false, 0, ""]) test(`whole-file reads preserve refusal ${String(reason)} without falling back`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  fs.readAll = async () => { throw reason; };
  fs.openSnapshot = async () => { assert.fail("unexpected fallback"); };
  try { await assert.rejects(readFuseFile(fs, "/file"), error => Object.is(error, reason)); }
  finally { await fs.destroy!(); }
});

test("memory whole-file reads preserve snapshot contents and update only access time", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3));
  const entry = await resolveFusePath(fs, "/file");
  const snapshot = await fs.openSnapshot!(entry.ino);
  const writer = await fs.open(entry.ino, { access: "write" });
  try {
    await fs.setattr!(entry.ino, { atimeNs: 0n });
    const before = await fs.getattr(entry.ino);
    const first = await fs.readAll!(entry.ino, Infinity);
    const after = await fs.getattr(entry.ino);
    assert.equal(before.atimeNs, 0n);
    assert.ok(after.atimeNs !== undefined && after.atimeNs > 0n);
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(after.ctimeNs, before.ctimeNs);
    assert.equal(after.revision, before.revision);
    await fs.write!(entry.ino, writer, 0n, Uint8Array.of(9));
    assert.deepEqual(first, Uint8Array.of(1, 2, 3));
    assert.deepEqual(await fs.read(entry.ino, snapshot, 0n, 3), Uint8Array.of(1, 2, 3));
    assert.deepEqual(await fs.readAll!(entry.ino, Infinity), Uint8Array.of(9, 2, 3));
  } finally {
    await fs.release(entry.ino, writer);
    await fs.release(entry.ino, snapshot);
    await entry.forget();
    await fs.destroy!();
  }
});
