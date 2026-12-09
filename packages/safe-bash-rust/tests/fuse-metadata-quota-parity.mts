import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
const bytes = (s: string) => new TextEncoder().encode(s);

test("root requires one metadata unit", async () => {
  assert.throws(() => createMemoryFuseFileSystem({ maxMetadataUnits: 0 }));
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 1 });
  await assert.rejects(fs.mkdir!(fs.root, bytes("a"), 0o755), {code: "ENOSPC"});
  await assert.rejects(fs.lookup(fs.root, bytes("a")), {code: "ENOENT"});
  await fs.destroy();
});

test("names and retained inodes have separate metadata lifetimes", async () => {
  for (const kind of ["directory", "symlink"]) {
    const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 3 });
    const entry = kind === "directory"
      ? await fs.mkdir!(fs.root, bytes("a"), 0o755)
      : await fs.symlink!(fs.root, bytes("a"), bytes("x"));
    await assert.rejects(fs.mkdir!(fs.root, bytes("b"), 0o755), {code: "ENOSPC"});
    if (kind === "directory") await fs.rmdir!(fs.root, bytes("a"));
    else await fs.unlink!(fs.root, bytes("a"));
    await assert.rejects(fs.mkdir!(fs.root, bytes("b"), 0o755), {code: "ENOSPC"});
    await fs.forget(entry.ino, 1);
    const replacement = await fs.mkdir!(fs.root, bytes("b"), 0o755);
    await fs.forget(replacement.ino, 1); await fs.destroy();
  }
});

test("handle quota refuses truncation before effects and refunds release", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  const file = await fs.create!(fs.root, bytes("a"), {flag: "w", access: "readwrite"});
  await fs.write!(file.ino, file.fh, 0n, bytes("keep"));
  await assert.rejects(fs.open(file.ino), {code: "ENOSPC"});
  await assert.rejects(fs.opendir(fs.root), {code: "ENOSPC"});
  await assert.rejects(fs.create!(fs.root, bytes("a"), {flag: "w"}), {code: "ENOSPC"});
  assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 4), bytes("keep"));
  await fs.release(file.ino, file.fh);
  const dir = await fs.opendir(fs.root);
  await assert.rejects(fs.open(file.ino), {code: "ENOSPC"});
  await fs.releasedir(fs.root, dir);
  const handle = await fs.open(file.ino);
  await fs.release(file.ino, handle); await fs.forget(file.ino, 1); await fs.destroy();
});

test("failed creation refunds its handle reservation", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 3 });
  await assert.rejects(fs.create!(fs.root, bytes("a"), {flag: "w"}), {code: "ENOSPC"});
  await assert.rejects(fs.lookup(fs.root, bytes("a")), {code: "ENOENT"});
  const file = await fs.createAnonymous!(fs.root, 0o600);
  await fs.forget(file.ino, 1);
  await assert.rejects(fs.opendir(fs.root), {code: "ENOSPC"});
  await fs.release(file.ino, file.fh);
  const dir = await fs.opendir(fs.root); await fs.releasedir(fs.root, dir); await fs.destroy();
});

test("hardlinks charge only a name and rename does not allocate an inode", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  const file = await fs.create!(fs.root, bytes("a"), {flag: "w"});
  await fs.release(file.ino, file.fh);
  const alias = await fs.link!(file.ino, fs.root, bytes("b"));
  await assert.rejects(fs.link!(file.ino, fs.root, bytes("c")), {code: "ENOSPC"});
  await fs.rename!(fs.root, bytes("b"), fs.root, bytes("c"));
  await fs.unlink!(fs.root, bytes("a"));
  const second = await fs.link!(file.ino, fs.root, bytes("b"));
  await fs.forget(file.ino, 1); await fs.forget(alias.ino, 1); await fs.forget(second.ino, 1); await fs.destroy();
});

test("publication admits metadata before replacement and preserves identity at capacity", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  const file = await fs.create!(fs.root, bytes("a"), {flag: "w"});
  await fs.write!(file.ino, file.fh, 0n, bytes("old")); await fs.release(file.ino, file.fh);
  const expected = (await fs.getattr(file.ino)).revision!;
  async function* source() { yield bytes("new"); }
  await assert.rejects(fs.publish!(fs.root, bytes("a"), source(), {expected}), {code: "ENOSPC"});
  const handle = await fs.open(file.ino);
  assert.deepEqual(await fs.read(file.ino, handle, 0n, 3), bytes("old")); await fs.release(file.ino, handle);
  const published = await fs.publish!(fs.root, bytes("a"), source(), {expected, preserveIdentity: true});
  assert.equal(published.ino, file.ino);
  await fs.forget(file.ino, 2); await fs.destroy();
});
