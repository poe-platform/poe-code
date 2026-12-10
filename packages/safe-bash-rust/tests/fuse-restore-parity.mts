import { mkdirFusePath, renameFusePath, setattrFusePath, statFusePath, writeFuseFile } from "../../safe-fs/src/runtime-core.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
const encode = (value: string) => new TextEncoder().encode(value);

test("mode restoration survives creation cancellation and keeps directory cookies", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory, controller = new AbortController();
  try {
    const directory = await fs.mkdir!(fs.root, encode("dir"), 0o700, { restoreMode: 0o500, signal: controller.signal });
    await writeFuseFile(memory, "/dir/file", encode("data"));
    const dh = await fs.opendir(directory.ino);
    controller.abort();
    await directory.modeRestore!.restore(); await directory.modeRestore!.restore();
    assert.equal((await statFusePath(memory, "/dir")).mode! & 0o7777, 0o500);
    assert.equal((await fs.readdir(directory.ino, dh, 0n, 10)).entries.length, 1);
  } finally { await fs.destroy(); }
});

test("restoration follows detached inode and never modifies replacement", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  try {
    const directory = await fs.mkdir!(fs.root, encode("dir"), 0o700, { restoreMode: 0o500 });
    const dh = await fs.opendir(directory.ino);
    await fs.forget(directory.ino, 1); await fs.rmdir!(fs.root, encode("dir"));
    await mkdirFusePath(memory, "/dir", { mode: 0o777 });
    await directory.modeRestore!.restore();
    assert.equal((await fs.getattr(directory.ino)).mode! & 0o7777, 0o500);
    assert.equal((await statFusePath(memory, "/dir")).mode! & 0o7777, 0o777);
    await fs.releasedir(directory.ino, dh);
  } finally { await fs.destroy(); }
});

test("restoration revalidates ancestors and refuses foreign mode changes permanently", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await mkdirFusePath(memory, "/parent");
  try {
    const parent = await fs.lookup(fs.root, encode("parent"));
    const directory = await fs.mkdir!(parent.ino, encode("dir"), 0o700, {
      restoreMode: 0o500, ancestors: [{ parent: fs.root, name: encode("parent"), ino: parent.ino }],
    });
    await renameFusePath(memory, "/parent", "/moved"); await mkdirFusePath(memory, "/parent");
    await assert.rejects(directory.modeRestore!.restore(), { code: "EAGAIN" });
    assert.equal((await statFusePath(memory, "/moved/dir")).mode! & 0o7777, 0o700);
    const changed = await fs.mkdir!(fs.root, encode("changed"), 0o700, { restoreMode: 0o500 });
    await setattrFusePath(memory, "/changed", { mode: 0o600 });
    await assert.rejects(changed.modeRestore!.restore(), { code: "EAGAIN" });
    await setattrFusePath(memory, "/changed", { mode: 0o700 });
    await assert.rejects(changed.modeRestore!.restore(), { code: "EAGAIN" });
  } finally { await fs.destroy(); }
  assert.equal((await statFusePath(memory, "/changed")).mode! & 0o7777, 0o700);
});

test("destroy restores before cleanup and invalid modes leave no entry", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await assert.rejects(fs.mkdir!(fs.root, encode("invalid"), 0o700, { restoreMode: 0o10000 }), { code: "EINVAL" });
  await assert.rejects(statFusePath(memory, "/invalid", { followFinal: false }), { code: "ENOENT" });
  const kept = await fs.mkdir!(fs.root, encode("kept"), 0o700, { restoreMode: 0o500 });
  const owned = await fs.mkdir!(fs.root, encode("owned"), 0o700, { restoreMode: 0o500, ownCleanup: true });
  await writeFuseFile(memory, "/owned/file", encode("data"));
  await assert.rejects(fs.destroy(), { code: "EACCES" });
  await kept.modeRestore!.restore(); await owned.modeRestore!.restore();
  assert.equal((await statFusePath(memory, "/kept")).mode! & 0o7777, 0o500);
  assert.equal((await statFusePath(memory, "/owned")).mode! & 0o7777, 0o500);
  await assert.rejects(owned.cleanup!.remove(), { code: "EACCES" });
});


test("destroy continues restoration and cleanup after a foreign mode failure", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  const changed = await fs.mkdir!(fs.root, encode("changed"), 0o700, { restoreMode: 0o500 });
  const kept = await fs.mkdir!(fs.root, encode("kept"), 0o700, { restoreMode: 0o400 });
  const owned = await fs.mkdir!(fs.root, encode("owned"), 0o700, { ownCleanup: true });
  await setattrFusePath(memory, "/changed", { mode: 0o600 });
  await assert.rejects(fs.destroy(), { code: "EAGAIN" });
  await assert.rejects(changed.modeRestore!.restore(), { code: "EAGAIN" });
  await kept.modeRestore!.restore(); await owned.cleanup!.remove();
  assert.equal((await statFusePath(memory, "/changed")).mode! & 0o7777, 0o600);
  assert.equal((await statFusePath(memory, "/kept")).mode! & 0o7777, 0o400);
  await assert.rejects(statFusePath(memory, "/owned", { followFinal: false }), { code: "ENOENT" });
});
