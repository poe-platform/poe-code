import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";
const encode = (value: string) => new TextEncoder().encode(value);

test("cleanup keeps retained parent after rename and lookup release", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/parent/tree", { recursive: true });
  await memory.writeFile("/parent/tree/file", encode("original"));
  const fs = memory.fuse!;
  try {
    const parent = await fs.lookup(fs.root, encode("parent")), tree = await fs.lookup(parent.ino, encode("tree"));
    const cleanup = await fs.prepareTreeCleanup!(parent.ino, encode("tree"), tree.ino);
    await fs.checkTreeCleanup!(cleanup, tree.ino);
    await fs.forget(tree.ino, 1); await fs.forget(parent.ino, 1);
    await memory.rename("/parent", "/moved");
    await memory.mkdir("/parent/tree", { recursive: true });
    await memory.writeFile("/parent/tree/file", encode("replacement"));
    await cleanup.remove(); await cleanup.remove(); await cleanup.close();
    await assert.rejects(memory.lstat("/moved/tree"), { code: "ENOENT" });
    assert.deepEqual(await memory.readFile("/parent/tree/file"), encode("replacement"));
  } finally { await fs.destroy(); }
});

test("cleanup refuses replacements and repeats its settled failure", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/tree");
  const fs = memory.fuse!;
  try {
    const tree = await fs.lookup(fs.root, encode("tree"));
    const cleanup = await fs.prepareTreeCleanup!(fs.root, encode("tree"), tree.ino);
    await memory.rename("/tree", "/moved"); await memory.mkdir("/tree");
    await assert.rejects(cleanup.remove(), { code: "EAGAIN" });
    await assert.rejects(cleanup.remove(), { code: "EAGAIN" });
    await assert.rejects(cleanup.close(), { code: "EAGAIN" });
    await assert.rejects(fs.checkTreeCleanup!(cleanup, tree.ino), { code: "EAGAIN" });
    await memory.stat("/tree"); await memory.stat("/moved");
  } finally { await fs.destroy(); }
});

test("close and cancelled removal retire without deleting data", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/tree");
  const fs = memory.fuse!;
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
    await memory.stat("/tree");
  } finally { await fs.destroy(); }
  await memory.stat("/tree");
});

test("destruction attempts all cleanup and keeps its first failure", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/locked"); await memory.writeFile("/locked/file", encode("locked"));
  await memory.mkdir("/removable");
  const fs = memory.fuse!;
  const locked = await fs.lookup(fs.root, encode("locked")), removable = await fs.lookup(fs.root, encode("removable"));
  const a = await fs.prepareTreeCleanup!(fs.root, encode("locked"), locked.ino);
  const b = await fs.prepareTreeCleanup!(fs.root, encode("removable"), removable.ino);
  await memory.chmod("/locked", 0o500);
  await assert.rejects(fs.destroy(), { code: "EACCES" });
  await assert.rejects(fs.destroy(), { code: "EACCES" });
  await assert.rejects(a.remove(), { code: "EACCES" });
  await b.remove();
  await assert.rejects(memory.lstat("/removable"), { code: "ENOENT" });
  assert.deepEqual(await memory.readFile("/locked/file"), encode("locked"));
});

test("destruction drains caller cancellation without reporting it twice", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/tree");
  const fs = memory.fuse!;
  const tree = await fs.lookup(fs.root, encode("tree"));
  const cleanup = await fs.prepareTreeCleanup!(fs.root, encode("tree"), tree.ino);
  const controller = new AbortController(), reason = new Error("cancelled");
  controller.abort(reason);
  const removing = cleanup.remove({ signal: controller.signal });
  await fs.destroy();
  await assert.rejects(removing, error => error === reason);
});


test("mkdir acquires cleanup atomically and destroy removes the owned tree", async () => {
  const memory = new MemoryFileSystem();
  const fs = memory.fuse!;
  const directory = await fs.mkdir!(fs.root, encode("owned"), 0o700, { ownCleanup: true });
  await fs.checkTreeCleanup!(directory.cleanup!, directory.ino);
  await memory.writeFile("/owned/file", encode("private"));
  await fs.forget(directory.ino, 1);
  await fs.destroy();
  await directory.cleanup!.remove();
  await assert.rejects(memory.lstat("/owned"), { code: "ENOENT" });
});

test("mkdir cleanup validation refuses before effects and close preserves data", async () => {
  const memory = new MemoryFileSystem();
  const fs = memory.fuse!;
  await assert.rejects(fs.mkdir!(fs.root, encode("invalid"), 0o10000, { ownCleanup: true }), { code: "EINVAL" });
  const directory = await fs.mkdir!(fs.root, encode("kept"), 0o700, { ownCleanup: true });
  await directory.cleanup!.close();
  await assert.rejects(fs.mkdir!(fs.root, encode("kept"), 0o700, { ownCleanup: true }), { code: "EEXIST" });
  await fs.destroy();
  await memory.stat("/kept");
  await assert.rejects(memory.lstat("/invalid"), { code: "ENOENT" });
});
