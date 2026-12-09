import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";

import { mkdirFusePath, renameFusePath, symlinkFusePath, linkFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath, writeFuseFile, readFuseFile, readFuseDirectory, statFusePath } from "../src/fs/fuse-runtime.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
async function confine(fs: FuseFileSystem) {
  const root = await resolveFusePath(fs, "/out");
  const confined = scopeFuseFileSystem(fs, () => {}, new AbortController().signal, { writableRoots: [{ ino: root.ino, ancestors: root.ancestors }] });
  onTestFinished(async () => { await confined.destroy(); await root.forget(); await fs.destroy(); });
  return confined;
}

test("a retained root rejects replacement by another directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out");
  const confined = await confine(fs);
  await renameFusePath(fs, "/out", "/parked");
  await mkdirFusePath(fs, "/out");
  await assert.rejects(async () => writeFuseFile(confined, "/out/file", Uint8Array.of(1)), { code: "EACCES" });
  assert.deepEqual(await readFuseDirectory(fs, "/out"), []);
});

test("scoped mutations preserve the retained root through native appends", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out");
  await mkdirFusePath(fs, "/private");
  const scoped = scopeFuseFileSystem(fs, () => {}, new AbortController().signal);
  const confined = await confine(scoped);
  await writeFuseFile(confined, "/out/file", Uint8Array.of(1));
  await renameFusePath(fs, "/out", "/parked");
  await symlinkFusePath(fs, "private", "/out");
  await assert.rejects(async () => writeFuseFile(confined, "/out/file", Uint8Array.of(2), { flag: "a", noFollow: true }), { code: "EACCES" });
  assert.deepEqual(await readFuseDirectory(fs, "/private"), []);
  assert.deepEqual(await readFuseFile(fs, "/parked/file"), Uint8Array.of(1));
});

test("streamed chunks reject a moved parent before modifying the retained file", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out/sub", { recursive: true });
  await mkdirFusePath(fs, "/private");
  const confined = await confine(fs);
  const bytes = (async function* () {
    yield Uint8Array.of(1);
    await renameFusePath(fs, "/out/sub", "/private/sub");
    await mkdirFusePath(fs, "/out/sub");
    await writeFuseFile(fs, "/out/sub/file", Uint8Array.of(9));
    yield Uint8Array.of(2);
  })();
  await assert.rejects(writeFuseFile(confined, "/out/sub/file", bytes), { code: "EAGAIN" });
  assert.deepEqual(await readFuseFile(fs, "/private/sub/file"), Uint8Array.of(1));
  assert.deepEqual(await readFuseFile(fs, "/out/sub/file"), Uint8Array.of(9));
});

test("hardlinks reject symlink traversal on their source as well as destination", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out");
  await mkdirFusePath(fs, "/private");
  await writeFuseFile(fs, "/private/file", Uint8Array.of(1));
  await symlinkFusePath(fs, "../private", "/out/sub");
  const confined = await confine(fs);
  await assert.rejects(async () => linkFusePath(confined, "/out/sub/file", "/out/link", { maxSymlinks: 0 }), { code: "ELOOP" });
  await assert.rejects(statFusePath(fs, "/out/link"), { code: "ENOENT" });
});

test("device aliases cannot bypass the confined backing namespace during append", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out");
  await symlinkFusePath(fs, "/dev/null", "/out/file");
  const confined = await confine(createDeviceFuseFileSystem(fs));
  await assert.rejects(async () => writeFuseFile(confined, "/out/file", Uint8Array.of(1), { flag: "a", noFollow: true }), { code: "ELOOP" });
});
