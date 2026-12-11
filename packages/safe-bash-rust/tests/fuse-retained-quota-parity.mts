import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);

test("anonymous shared growth admits replacement peak and reclaims on final release", async () => {
  const fs = createMemoryFuseFileSystem({maxRetainedBytes: 6, maxBytes: 6});
  const file = await fs.createAnonymous!(fs.root, 0o600);
  await fs.setattr!(file.ino, {size: 3n}, file.fh);
  await fs.write!(file.ino, file.fh, 0n, bytes("abc"));
  // Pin the allocation so growth needs a replacement even when the memory
  // provider reserved spare capacity for the initial write.
  const snapshot = await fs.openSnapshot!(file.ino);
  await assert.rejects(fs.write!(file.ino, file.fh, 3n, bytes("d")), {code: "ENOSPC"});
  assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 6), bytes("abc"));
  await fs.forget(file.ino, 1);
  const other = await fs.createAnonymous!(fs.root, 0o600);
  await assert.rejects(fs.setattr!(other.ino, {size: 4n}, other.fh), {code: "ENOSPC"});
  await fs.release(file.ino, file.fh);
  await fs.release(file.ino, snapshot);
  await fs.setattr!(other.ino, {size: 6n}, other.fh);
  await fs.release(other.ino, other.fh); await fs.forget(other.ino, 1);
  await fs.destroy();
});

test("publication charges chunks and assembly and refunds failures", async () => {
  const fs = createMemoryFuseFileSystem({maxRetainedBytes: 10, maxBytes: 3, maxFileBytes: 3});
  await writeFuseFile(fs, "/f", bytes("old"));
  const original = await fs.lookup(fs.root, bytes("f"));
  const options = {expected: original.attr.revision!, preserveIdentity: true};
  let pulls = 0, closes = 0;
  async function* source(chunks: string[]) {
    try { for (const chunk of chunks) { pulls++; yield bytes(chunk); } pulls++; }
    finally { closes++; }
  }
  await assert.rejects(fs.publish!(fs.root, bytes("f"), source(["n", "ew"]), options), {code: "ENOSPC"});
  assert.equal(pulls, 3); assert.equal(closes, 1);
  assert.deepEqual(await readFuseFile(fs, "/f"), bytes("old"));
  const published = await fs.publish!(fs.root, bytes("f"), source(["new"]), options);
  assert.equal(published.ino, original.ino);
  assert.deepEqual(await readFuseFile(fs, "/f"), bytes("new"));
  await fs.forget(original.ino, 2); await fs.destroy();
});

test("names and symlink targets have independent ownership", async () => {
  const fs = createMemoryFuseFileSystem({maxRetainedBytes: 6, maxBytes: 0});
  const link = await fs.symlink!(fs.root, bytes("a"), bytes("x"));
  const alias = await fs.link!(link.ino, fs.root, bytes("b"));
  await assert.rejects(fs.mkdir!(fs.root, bytes("c"), 0o755), {code: "ENOSPC"});
  await fs.unlink!(fs.root, bytes("a")); await fs.unlink!(fs.root, bytes("b"));
  const dir = await fs.mkdir!(fs.root, bytes("aa"), 0o755);
  await assert.rejects(fs.mkdir!(fs.root, bytes("c"), 0o755), {code: "ENOSPC"});
  assert.deepEqual(await fs.readlink(link.ino), bytes("x"));
  await fs.forget(link.ino, 1); await fs.forget(alias.ino, 1);
  const other = await fs.mkdir!(fs.root, bytes("c"), 0o755);
  await fs.forget(dir.ino, 1); await fs.forget(other.ino, 1); await fs.destroy();
});

test("rename admits only name growth and refuses without namespace effects", async () => {
  const fs = createMemoryFuseFileSystem({maxRetainedBytes: 2});
  const dir = await fs.mkdir!(fs.root, bytes("a"), 0o755);
  await fs.rename!(fs.root, bytes("a"), fs.root, bytes("b"));
  await assert.rejects(fs.rename!(fs.root, bytes("b"), fs.root, bytes("cc")), {code: "ENOSPC"});
  const moved = await fs.lookup(fs.root, bytes("b"));
  assert.equal(moved.ino, dir.ino);
  await assert.rejects(fs.lookup(fs.root, bytes("cc")), {code: "ENOENT"});
  await fs.rmdir!(fs.root, bytes("b"));
  const replacement = await fs.mkdir!(fs.root, bytes("c"), 0o755);
  await fs.forget(dir.ino, 2); await fs.forget(replacement.ino, 1); await fs.destroy();
});

test("first write preallocation obeys retained and logical capacity", async () => {
  for (const maxBytes of [256 * 1024 * 1024, 20000]) {
    const fs = createMemoryFuseFileSystem({maxRetainedBytes: 70000, maxBytes});
    const data = new Uint8Array(10000).fill(1);
    await writeFuseFile(fs, "/a", data);
    const second = writeFuseFile(fs, "/b", data);
    if (maxBytes === 20000) await second;
    else await assert.rejects(second, {code: "ENOSPC"});
    assert.deepEqual(await readFuseFile(fs, "/a"), data);
    await fs.destroy();
  }
});
