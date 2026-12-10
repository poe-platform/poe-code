import { mkdirFusePath, renameFusePath, scopeFuseFileSystem, setattrFusePath, statFusePath, writeFuseFile } from "../../safe-fs/src/runtime-core.js";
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

test("restoration revalidates ancestors and refuses foreign mode changes permanently", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  const fs = scopeFuseFileSystem(memory, () => {}, new AbortController().signal);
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
