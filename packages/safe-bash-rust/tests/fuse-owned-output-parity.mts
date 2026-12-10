import { readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "../../safe-fs/src/runtime-core.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
const encode = (value: string) => new TextEncoder().encode(value);

test("owned output tracks write, append and metadata revisions", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  try {
    const file = await fs.create!(fs.root, encode("owned"), { flag: "w", access: "readwrite", ownCleanup: true });
    await fs.checkTreeCleanup!(file.cleanup!, file.ino);
    await fs.write!(file.ino, file.fh, 0n, encode("abc"));
    await fs.append!(file.ino, file.fh, encode("d"));
    await fs.setattr!(file.ino, { size: 3n, mode: 0o400 }, file.fh);
    await fs.write!(file.ino, file.fh, 0n, encode("z"));
    assert.deepEqual(await readFuseFile(memory, "/owned"), encode("zbc"));
    await file.cleanup!.remove();
    await assert.rejects(statFusePath(memory, "/owned", { followFinal: false }), { code: "ENOENT" });
    assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 10), encode("zbc"));
    await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); }
});

for (const replacement of [false, true]) {
  test(`owned output refuses external changes: replacement=${replacement}`, async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    try {
      const file = await fs.create!(fs.root, encode("owned"), { flag: "w", access: "readwrite", ownCleanup: true });
      await fs.write!(file.ino, file.fh, 0n, encode("original"));
      if (replacement) await renameFusePath(memory, "/owned", "/moved");
      await writeFuseFile(memory, "/owned", encode("foreign"));
      await assert.rejects(fs.write!(file.ino, file.fh, 0n, encode("bad")), { code: "EAGAIN" });
      await assert.rejects(fs.append!(file.ino, file.fh, encode("bad")), { code: "EAGAIN" });
      await assert.rejects(fs.write!(file.ino, file.fh, 0n, new Uint8Array()), { code: "EAGAIN" });
      await assert.rejects(fs.setattr!(file.ino, {}, file.fh), { code: "EAGAIN" });
      await assert.rejects(fs.setattr!(file.ino, { size: 1n }, file.fh), { code: "EAGAIN" });
      await assert.rejects(file.cleanup!.remove(), { code: "EAGAIN" });
      assert.deepEqual(await readFuseFile(memory, "/owned"), encode("foreign"));
      if (replacement) assert.deepEqual(await readFuseFile(memory, "/moved"), encode("original"));
    } finally { await fs.destroy(); }
  });
}

test("cleanup keeps unlinked output bytes charged until retirement", async () => {
  // The TS retained-byte limit also includes the two-byte namespace key.
  const memory = createMemoryFuseFileSystem({ maxRetainedBytes: 5, maxFileBytes: 3 }), fs = memory;
  try {
    const file = await fs.create!(fs.root, encode("a"), { flag: "w", ownCleanup: true });
    await fs.write!(file.ino, file.fh, 0n, encode("abc"));
    await fs.unlink!(fs.root, encode("a"));
    await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
    await assert.rejects(writeFuseFile(memory, "/b", encode("abc")), { code: "ENOSPC" });
    await file.cleanup!.close();
    await writeFuseFile(memory, "/b", encode("abc"));
  } finally { await fs.destroy(); }
});

test("close keeps owned content and destroy removes active outputs", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  const keep = await fs.create!(fs.root, encode("keep"), { flag: "w", ownCleanup: true });
  const remove = await fs.create!(fs.root, encode("remove"), { flag: "w", ownCleanup: true });
  await fs.write!(keep.ino, keep.fh, 0n, encode("kept"));
  await fs.write!(remove.ino, remove.fh, 0n, encode("temporary"));
  await keep.cleanup!.close();
  await fs.destroy();
  assert.deepEqual(await readFuseFile(memory, "/keep"), encode("kept"));
  await assert.rejects(statFusePath(memory, "/remove", { followFinal: false }), { code: "ENOENT" });
  await remove.cleanup!.remove();
});
