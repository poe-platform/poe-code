import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";
const encode = (value: string) => new TextEncoder().encode(value);

test("owned output tracks write, append and metadata revisions", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  try {
    const file = await fs.create!(fs.root, encode("owned"), { flag: "w", access: "readwrite", ownCleanup: true });
    await fs.checkTreeCleanup!(file.cleanup!, file.ino);
    await fs.write!(file.ino, file.fh, 0n, encode("abc"));
    await fs.append!(file.ino, file.fh, encode("d"));
    await fs.setattr!(file.ino, { size: 3n, mode: 0o400 }, file.fh);
    await fs.write!(file.ino, file.fh, 0n, encode("z"));
    assert.deepEqual(await memory.readFile("/owned"), encode("zbc"));
    await file.cleanup!.remove();
    await assert.rejects(memory.lstat("/owned"), { code: "ENOENT" });
    assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 10), encode("zbc"));
    await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); }
});

for (const replacement of [false, true]) {
  test(`owned output refuses external changes: replacement=${replacement}`, async () => {
    const memory = new MemoryFileSystem(), fs = memory.fuse!;
    try {
      const file = await fs.create!(fs.root, encode("owned"), { flag: "w", access: "readwrite", ownCleanup: true });
      await fs.write!(file.ino, file.fh, 0n, encode("original"));
      if (replacement) await memory.rename("/owned", "/moved");
      await memory.writeFile("/owned", encode("foreign"));
      await assert.rejects(fs.write!(file.ino, file.fh, 0n, encode("bad")), { code: "EAGAIN" });
      await assert.rejects(fs.append!(file.ino, file.fh, encode("bad")), { code: "EAGAIN" });
      await assert.rejects(fs.write!(file.ino, file.fh, 0n, new Uint8Array()), { code: "EAGAIN" });
      await assert.rejects(fs.setattr!(file.ino, {}, file.fh), { code: "EAGAIN" });
      await assert.rejects(fs.setattr!(file.ino, { size: 1n }, file.fh), { code: "EAGAIN" });
      await assert.rejects(file.cleanup!.remove(), { code: "EAGAIN" });
      assert.deepEqual(await memory.readFile("/owned"), encode("foreign"));
      if (replacement) assert.deepEqual(await memory.readFile("/moved"), encode("original"));
    } finally { await fs.destroy(); }
  });
}

test("cleanup keeps unlinked output bytes charged until retirement", async () => {
  // The TS retained-byte limit also includes the two-byte namespace key.
  const memory = new MemoryFileSystem({ maxRetainedBytes: 5, maxFileBytes: 3 }), fs = memory.fuse!;
  try {
    const file = await fs.create!(fs.root, encode("a"), { flag: "w", ownCleanup: true });
    await fs.write!(file.ino, file.fh, 0n, encode("abc"));
    await fs.unlink!(fs.root, encode("a"));
    await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
    await assert.rejects(memory.writeFile("/b", encode("abc")), { code: "ENOSPC" });
    await file.cleanup!.close();
    await memory.writeFile("/b", encode("abc"));
  } finally { await fs.destroy(); }
});

test("close keeps owned content and destroy removes active outputs", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  const keep = await fs.create!(fs.root, encode("keep"), { flag: "w", ownCleanup: true });
  const remove = await fs.create!(fs.root, encode("remove"), { flag: "w", ownCleanup: true });
  await fs.write!(keep.ino, keep.fh, 0n, encode("kept"));
  await fs.write!(remove.ino, remove.fh, 0n, encode("temporary"));
  await keep.cleanup!.close();
  await fs.destroy();
  assert.deepEqual(await memory.readFile("/keep"), encode("kept"));
  await assert.rejects(memory.lstat("/remove"), { code: "ENOENT" });
  await remove.cleanup!.remove();
});
