import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { MemoryStore } from "../src/fs/memory/store.js";
import { readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { setattrFusePath } from "../src/fs/fuse-path-mutations.js";

const encode = (value: string) => new TextEncoder().encode(value);

test("close keeps owned content and destroy removes active outputs", async () => {
  const store = new MemoryStore();
  const memory = store.createFuseFileSystem(), fs = store.createFuseFileSystem();
  onTestFinished(() => memory.destroy());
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

test("destroy restores before cleanup and invalid modes leave no entry", async () => {
  const store = new MemoryStore();
  const memory = store.createFuseFileSystem(), fs = store.createFuseFileSystem();
  onTestFinished(() => memory.destroy());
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
  const store = new MemoryStore();
  const memory = store.createFuseFileSystem(), fs = store.createFuseFileSystem();
  onTestFinished(() => memory.destroy());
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
