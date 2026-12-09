import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const encode = (value: string) => new TextEncoder().encode(value);

test("cleanup keeps retained parent after rename and lookup release", async () => {
  const fs = createMemoryFuseFileSystem();
  const createdParent = await fs.mkdir!(fs.root, encode("parent"), 0o755);
  const createdTree = await fs.mkdir!(createdParent.ino, encode("tree"), 0o755);
  await fs.forget(createdTree.ino, 1); await fs.forget(createdParent.ino, 1);
  await writeFuseFile(fs, "/parent/tree/file", encode("original"));
  try {
    const parent = await fs.lookup(fs.root, encode("parent")), tree = await fs.lookup(parent.ino, encode("tree"));
    const cleanup = await fs.prepareTreeCleanup!(parent.ino, encode("tree"), tree.ino);
    await fs.checkTreeCleanup!(cleanup, tree.ino);
    await fs.forget(tree.ino, 1); await fs.forget(parent.ino, 1);
    await fs.rename!(fs.root, encode("parent"), fs.root, encode("moved"));
    const replacementParent = await fs.mkdir!(fs.root, encode("parent"), 0o755);
    const replacementTree = await fs.mkdir!(replacementParent.ino, encode("tree"), 0o755);
    await fs.forget(replacementTree.ino, 1); await fs.forget(replacementParent.ino, 1);
    await writeFuseFile(fs, "/parent/tree/file", encode("replacement"));
    await cleanup.remove(); await cleanup.remove(); await cleanup.close();
    const moved = await fs.lookup(fs.root, encode("moved"));
    await assert.rejects(fs.lookup(moved.ino, encode("tree")), { code: "ENOENT" }); await fs.forget(moved.ino, 1);
    assert.deepEqual(await readFuseFile(fs, "/parent/tree/file"), encode("replacement"));
  } finally { await fs.destroy(); }
});

test("cleanup refuses replacements and repeats its settled failure", async () => {
  const fs = createMemoryFuseFileSystem();
  await fs.mkdir!(fs.root, encode("tree"), 0o755);
  try {
    const tree = await fs.lookup(fs.root, encode("tree"));
    const cleanup = await fs.prepareTreeCleanup!(fs.root, encode("tree"), tree.ino);
    await fs.rename!(fs.root, encode("tree"), fs.root, encode("moved")); await fs.mkdir!(fs.root, encode("tree"), 0o755);
    await assert.rejects(cleanup.remove(), { code: "EAGAIN" });
    await assert.rejects(cleanup.remove(), { code: "EAGAIN" });
    await assert.rejects(cleanup.close(), { code: "EAGAIN" });
    await assert.rejects(fs.checkTreeCleanup!(cleanup, tree.ino), { code: "EAGAIN" });
    await fs.lookup(fs.root, encode("tree")); await fs.lookup(fs.root, encode("moved"));
  } finally { await fs.destroy(); }
});

test("close and cancelled removal retire without deleting data", async () => {
  const fs = createMemoryFuseFileSystem();
  await fs.mkdir!(fs.root, encode("tree"), 0o755);
  try {
    const tree = await fs.lookup(fs.root, encode("tree"));
    const closed = await fs.prepareTreeCleanup!(fs.root, encode("tree"), tree.ino);
    await closed.close(); await closed.close();
    await assert.rejects(closed.remove(), { code: "EBADF" });
    const cleanup = await fs.prepareTreeCleanup!(fs.root, encode("tree"), tree.ino);
    const controller = new AbortController(), reason = new Error("cancelled");
    controller.abort(reason);
    await assert.rejects(cleanup.remove({ signal: controller.signal }), error => error === reason);
    await assert.rejects(cleanup.remove(), error => error === reason);
    await fs.getattr(tree.ino);
  } finally { await fs.destroy(); }
  await assert.rejects(fs.lookup(fs.root, encode("tree")), { code: "EBADF" });
});

test("destruction attempts all cleanup and keeps its first failure", async () => {
  const fs = createMemoryFuseFileSystem();
  await fs.mkdir!(fs.root, encode("locked"), 0o755); await writeFuseFile(fs, "/locked/file", encode("locked"));
  await fs.mkdir!(fs.root, encode("removable"), 0o755);
  const locked = await fs.lookup(fs.root, encode("locked")), removable = await fs.lookup(fs.root, encode("removable"));
  const a = await fs.prepareTreeCleanup!(fs.root, encode("locked"), locked.ino);
  const b = await fs.prepareTreeCleanup!(fs.root, encode("removable"), removable.ino);
  await fs.setattr!(locked.ino, { mode: 0o500 });
  const remove = b.remove; let removed = false;
  b.remove = async options => { await remove(options); removed = true; };
  await assert.rejects(fs.destroy(), { code: "EACCES" });
  await assert.rejects(fs.destroy(), { code: "EACCES" });
  await assert.rejects(a.remove(), { code: "EACCES" });
  assert.equal(removed, true);
  await remove();
});

test("destruction drains caller cancellation without reporting it twice", async () => {
  const fs = createMemoryFuseFileSystem();
  await fs.mkdir!(fs.root, encode("tree"), 0o755);
  const tree = await fs.lookup(fs.root, encode("tree"));
  const cleanup = await fs.prepareTreeCleanup!(fs.root, encode("tree"), tree.ino);
  const controller = new AbortController(), reason = new Error("cancelled");
  controller.abort(reason);
  const removing = cleanup.remove({ signal: controller.signal });
  await fs.destroy();
  await assert.rejects(removing, error => error === reason);
});


test("mkdir acquires cleanup atomically and destroy removes the owned tree", async () => {
  const fs = createMemoryFuseFileSystem();
  const directory = await fs.mkdir!(fs.root, encode("owned"), 0o700, { ownCleanup: true });
  await fs.checkTreeCleanup!(directory.cleanup!, directory.ino);
  await writeFuseFile(fs, "/owned/file", encode("private"));
  await fs.forget(directory.ino, 1);
  const remove = directory.cleanup!.remove; let removals = 0;
  directory.cleanup!.remove = async options => { removals++; await remove(options); };
  await fs.destroy();
  assert.equal(removals, 1); await remove();
});

test("mkdir cleanup validation refuses before effects and close preserves data", async () => {
  const fs = createMemoryFuseFileSystem();
  await assert.rejects(fs.mkdir!(fs.root, encode("invalid"), 0o10000, { ownCleanup: true }), { code: "EINVAL" });
  const directory = await fs.mkdir!(fs.root, encode("kept"), 0o700, { ownCleanup: true });
  await directory.cleanup!.close();
  await assert.rejects(fs.mkdir!(fs.root, encode("kept"), 0o700, { ownCleanup: true }), { code: "EEXIST" });
  await fs.lookup(fs.root, encode("kept"));
  await assert.rejects(fs.lookup(fs.root, encode("invalid")), { code: "ENOENT" });
  await fs.destroy();
});
