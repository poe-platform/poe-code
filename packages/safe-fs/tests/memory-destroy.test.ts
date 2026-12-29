import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryStore } from "../src/fs/memory/store.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { linkFusePath, mkdirFusePath, removeFusePath, setattrFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { createTrackedMemoryFuseFileSystem, memoryUsage } from "./helpers/memory-ledger.js";

test("destroy releases linked files, snapshots and unlinked handles while the filesystem stays reachable", async () => {
  const fs = createTrackedMemoryFuseFileSystem();
  const baseline = memoryUsage(fs);
  await mkdirFusePath(fs, "/tree/nested", { recursive: true });
  await writeFuseFile(fs, "/tree/nested/file", new Uint8Array(1024 * 1024).fill(91));
  await linkFusePath(fs, "/tree/nested/file", "/alias");
  await symlinkFusePath(fs, "/alias", "/tree/link");
  const file = await resolveFusePath(fs, "/alias");
  const snapshot = await fs.openSnapshot!(file.ino);
  await writeFuseFile(fs, "/alias", new Uint8Array(1024 * 1024).fill(92));
  await writeFuseFile(fs, "/unlinked", new Uint8Array(1024 * 1024).fill(93));
  const unlinked = await resolveFusePath(fs, "/unlinked");
  const handle = await fs.open(unlinked.ino);
  await removeFusePath(fs, "/unlinked");
  await setattrFusePath(fs, "/tree", { mode: 0 });
  await fs.destroy();
  assert.deepEqual(memoryUsage(fs), baseline);
  await fs.destroy();
  assert.deepEqual(memoryUsage(fs), baseline);
  await assert.rejects(fs.read(file.ino, snapshot, 0n, 1), { code: "EBADF" });
  await assert.rejects(fs.read(unlinked.ino, handle, 0n, 1), { code: "EBADF" });
});

test("destroy preserves sibling views and releases content when the last view closes", async () => {
  const store = new MemoryStore();
  const first = store.createFuseFileSystem(), second = store.createFuseFileSystem();
  await writeFuseFile(first, "/file", Uint8Array.of(91));
  const node = store["root"].entries.get("file")!;
  assert.equal(node.type, "file");
  const data = node.allocation.data;
  await first.destroy();
  assert.deepEqual(await readFuseFile(second, "/file"), Uint8Array.of(91));
  await second.destroy();
  assert.equal(store["root"].entries.size, 0);
  assert.ok(data.every(byte => byte === 0), "owned storage must be scrubbed on final destruction");
});

test("destroying a mount leaves its backing memory alive", async () => {
  const fs = createTrackedMemoryFuseFileSystem();
  const baseline = memoryUsage(fs);
  await writeFuseFile(fs, "/file", Uint8Array.of(91));
  const mount = createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]);
  assert.deepEqual(await readFuseFile(mount, "/file"), Uint8Array.of(91));
  await mount.destroy();
  assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(91));
  await fs.destroy();
  assert.deepEqual(memoryUsage(fs), baseline);
});

test("destroy releases borrowed content without scrubbing the caller's buffer", async () => {
  const bytes = new Uint8Array(1024 * 1024).fill(91);
  const store = new MemoryStore({}, { "/nested/file": bytes });
  const fs = store.createFuseFileSystem();
  await fs.destroy();
  assert.equal(store["root"].entries.size, 0);
  assert.ok(bytes.every(byte => byte === 91));
  assert.equal(store["ledger"]["retainedBytes"], 0);
});

test("final destruction releases content even when an owned cleanup fails", async () => {
  const fs = createTrackedMemoryFuseFileSystem();
  const baseline = memoryUsage(fs);
  await fs.mkdir!(fs.root, new TextEncoder().encode("owned"), 0o700, { restoreMode: 0o500, ownCleanup: true });
  await writeFuseFile(fs, "/owned/file", new Uint8Array(1024).fill(91));
  await assert.rejects(fs.destroy(), { code: "EACCES" });
  assert.deepEqual(memoryUsage(fs), baseline);
});
