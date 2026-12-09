import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";
const encode = (value: string) => new TextEncoder().encode(value);

test("mode restoration survives creation cancellation and keeps directory cookies", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!, controller = new AbortController();
  try {
    const directory = await fs.mkdir!(fs.root, encode("dir"), 0o700, { restoreMode: 0o500, signal: controller.signal });
    await memory.writeFile("/dir/file", encode("data"));
    const dh = await fs.opendir(directory.ino);
    controller.abort();
    await directory.modeRestore!.restore(); await directory.modeRestore!.restore();
    assert.equal((await memory.stat("/dir")).mode & 0o7777, 0o500);
    assert.equal((await fs.readdir(directory.ino, dh, 0n, 10)).entries.length, 1);
  } finally { await fs.destroy(); }
});

test("restoration follows detached inode and never modifies replacement", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  try {
    const directory = await fs.mkdir!(fs.root, encode("dir"), 0o700, { restoreMode: 0o500 });
    const dh = await fs.opendir(directory.ino);
    await fs.forget(directory.ino, 1); await fs.rmdir!(fs.root, encode("dir"));
    await memory.mkdir("/dir", { mode: 0o777 });
    await directory.modeRestore!.restore();
    assert.equal((await fs.getattr(directory.ino)).mode & 0o7777, 0o500);
    assert.equal((await memory.stat("/dir")).mode & 0o7777, 0o777);
    await fs.releasedir(directory.ino, dh);
  } finally { await fs.destroy(); }
});

test("restoration revalidates ancestors and refuses foreign mode changes permanently", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  await memory.mkdir("/parent");
  try {
    const parent = await fs.lookup(fs.root, encode("parent"));
    const directory = await fs.mkdir!(parent.ino, encode("dir"), 0o700, {
      restoreMode: 0o500, ancestors: [{ parent: fs.root, name: encode("parent"), ino: parent.ino }],
    });
    await memory.rename("/parent", "/moved"); await memory.mkdir("/parent");
    await assert.rejects(directory.modeRestore!.restore(), { code: "EAGAIN" });
    assert.equal((await memory.stat("/moved/dir")).mode & 0o7777, 0o700);
    const changed = await fs.mkdir!(fs.root, encode("changed"), 0o700, { restoreMode: 0o500 });
    await memory.chmod("/changed", 0o600);
    await assert.rejects(changed.modeRestore!.restore(), { code: "EAGAIN" });
    await memory.chmod("/changed", 0o700);
    await assert.rejects(changed.modeRestore!.restore(), { code: "EAGAIN" });
  } finally { await fs.destroy(); }
  assert.equal((await memory.stat("/changed")).mode & 0o7777, 0o700);
});

test("destroy restores before cleanup and invalid modes leave no entry", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  await assert.rejects(fs.mkdir!(fs.root, encode("invalid"), 0o700, { restoreMode: 0o10000 }), { code: "EINVAL" });
  await assert.rejects(memory.lstat("/invalid"), { code: "ENOENT" });
  const kept = await fs.mkdir!(fs.root, encode("kept"), 0o700, { restoreMode: 0o500 });
  const owned = await fs.mkdir!(fs.root, encode("owned"), 0o700, { restoreMode: 0o500, ownCleanup: true });
  await memory.writeFile("/owned/file", encode("data"));
  await assert.rejects(fs.destroy(), { code: "EACCES" });
  await kept.modeRestore!.restore(); await owned.modeRestore!.restore();
  assert.equal((await memory.stat("/kept")).mode & 0o7777, 0o500);
  assert.equal((await memory.stat("/owned")).mode & 0o7777, 0o500);
  await assert.rejects(owned.cleanup!.remove(), { code: "EACCES" });
});


test("destroy continues restoration and cleanup after a foreign mode failure", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  const changed = await fs.mkdir!(fs.root, encode("changed"), 0o700, { restoreMode: 0o500 });
  const kept = await fs.mkdir!(fs.root, encode("kept"), 0o700, { restoreMode: 0o400 });
  const owned = await fs.mkdir!(fs.root, encode("owned"), 0o700, { ownCleanup: true });
  await memory.chmod("/changed", 0o600);
  await assert.rejects(fs.destroy(), { code: "EAGAIN" });
  await assert.rejects(changed.modeRestore!.restore(), { code: "EAGAIN" });
  await kept.modeRestore!.restore(); await owned.cleanup!.remove();
  assert.equal((await memory.stat("/changed")).mode & 0o7777, 0o600);
  assert.equal((await memory.stat("/kept")).mode & 0o7777, 0o400);
  await assert.rejects(memory.lstat("/owned"), { code: "ENOENT" });
});
