import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);

test("logical file byte limit excludes symlink targets", async () => {
  const fs = createMemoryFuseFileSystem({ maxBytes: 0 });
  const created = await fs.symlink!(fs.root, bytes("link"), bytes("target"));
  const published = await fs.publishSymlink!(fs.root, bytes("link"), bytes("replacement"), { expected: created.attr.revision! });
  assert.deepEqual(await fs.readlink(published.ino), bytes("replacement"));
  await fs.forget(created.ino, 1); await fs.forget(published.ino, 1); await fs.destroy();
});
test("preserve identity publication at full logical file byte capacity", async () => {
  const fs = createMemoryFuseFileSystem({ maxBytes: 3 });
  await writeFuseFile(fs, "/file", bytes("old"));
  const original = await fs.lookup(fs.root, bytes("file"));
  const fh = await fs.open(original.ino, { access: "read" });
  async function* source() { yield bytes("new"); }
  const result = await fs.publish!(fs.root, bytes("file"), source(), { expected: original.attr.revision!, preserveIdentity: true });
  assert.equal(result.ino, original.ino);
  assert.deepEqual(await fs.read(original.ino, fh, 0n, 3), bytes("new"));
  await fs.release(original.ino, fh); await fs.forget(original.ino, 2); await fs.destroy();
});

test("preserve identity at full namespace capacity", async () => {
  // Root, filename, inode, and the private publication fill the metadata budget.
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  const file = await fs.create!(fs.root, bytes("file"), { flag: "wx", access: "readwrite" });
  await fs.write!(file.ino, file.fh, 0n, bytes("old"));
  await fs.release(file.ino, file.fh);
  await assert.rejects(fs.create!(fs.root, bytes("other"), { flag: "wx" }), { code: "ENOSPC" });
  const original = await fs.lookup(fs.root, bytes("file"));
  async function* source() { yield bytes("new"); }
  const result = await fs.publish!(fs.root, bytes("file"), source(), { expected: original.attr.revision!, preserveIdentity: true });
  assert.equal(result.ino, original.ino);
  await fs.forget(original.ino, 3); await fs.destroy();
});
test("retained replaced file stays charged until release", async () => {
  const fs = createMemoryFuseFileSystem({ maxBytes: 3 });
  await writeFuseFile(fs, "/file", bytes("old"));
  const original = await fs.lookup(fs.root, bytes("file"));
  const options = { expected: original.attr.revision! };
  async function* source() { yield bytes("new"); }
  await assert.rejects(fs.publish!(fs.root, bytes("file"), source(), options), { code: "ENOSPC" });
  assert.deepEqual(await readFuseFile(fs, "/file"), bytes("old"));
  await fs.forget(original.ino, 1);
  const published = await fs.publish!(fs.root, bytes("file"), source(), options);
  assert.notEqual(published.ino, original.ino);
  assert.deepEqual(await readFuseFile(fs, "/file"), bytes("new"));
  await fs.forget(published.ino, 1); await fs.destroy();
});
test("oversized preserved publication is atomic and releases private bytes", async () => {
  const fs = createMemoryFuseFileSystem({ maxBytes: 3 });
  await writeFuseFile(fs, "/file", bytes("old"));
  const original = await fs.lookup(fs.root, bytes("file"));
  const options = { expected: original.attr.revision!, preserveIdentity: true };
  async function* source(value: string) { yield bytes(value); }
  await assert.rejects(fs.publish!(fs.root, bytes("file"), source("long"), options), { code: "ENOSPC" });
  assert.deepEqual(await readFuseFile(fs, "/file"), bytes("old"));
  const published = await fs.publish!(fs.root, bytes("file"), source("new"), options);
  assert.equal(published.ino, original.ino);
  await fs.forget(original.ino, 2); await fs.destroy();
});
test("replacement backup keeps retained versions charged", async () => {
  for (const cap of [12, 13]) {
    const fs = createMemoryFuseFileSystem({ maxBytes: cap });
    await writeFuseFile(fs, "/file", bytes("old"));
    await writeFuseFile(fs, "/backup", bytes("keep"));
    const original = await fs.lookup(fs.root, bytes("file"));
    const backup = await fs.lookup(fs.root, bytes("backup"));
    async function* source() { yield bytes("new"); }
    const result = fs.publish!(fs.root, bytes("file"), source(), { expected: original.attr.revision!,
      backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! } });
    if (cap === 12) {
      await assert.rejects(result, { code: "ENOSPC" });
      assert.deepEqual(await readFuseFile(fs, "/file"), bytes("old"));
      assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("keep"));
    } else {
      await fs.forget((await result).ino, 1);
      assert.deepEqual(await readFuseFile(fs, "/file"), bytes("new"));
      assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("old"));
    }
    await fs.forget(original.ino, 1); await fs.forget(backup.ino, 1); await fs.destroy();
  }
});

test("logical capacity checks after producer cleanup while private limits stop pulls", async () => {
  for (const logical of [true, false]) {
    const fs = createMemoryFuseFileSystem(logical ? { maxBytes: 3 } : { maxFileBytes: 3 });
    let pulls = 0, closes = 0;
    async function* source() {
      try {
        for (const value of ["abc", "d", "never"]) { pulls++; yield bytes(value); }
        pulls++;
      } finally { closes++; }
    }
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source(), { expected: null }), { code: logical ? "ENOSPC" : "EFBIG" });
    assert.equal(pulls, logical ? 4 : 2); assert.equal(closes, 1);
    await writeFuseFile(fs, "/reuse", bytes("abc"));
    await fs.destroy();
  }
});
