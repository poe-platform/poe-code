import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { linkFusePath, mkdirFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

function fixture() {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await upper.destroy(); await lower.destroy(); });
  return { fs, lower, upper };
}

test("overlay directory metadata signals unknown link counts without enumerating children", async () => {
  const { fs, lower, upper } = fixture();
  await mkdirFusePath(lower, "/m");
  await mkdirFusePath(lower, "/m/l1");
  await mkdirFusePath(lower, "/m/l2");
  await mkdirFusePath(fs, "/m/u1");
  assert.deepEqual((await readFuseDirectory(fs, "/m")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["l1", "l2", "u1"]);
  const highRead = vi.spyOn(upper, "readdir"), lowRead = vi.spyOn(lower, "readdir");

  assert.equal((await statFusePath(fs, "/m")).nlink, 1n);
  assert.equal((await fs.getattr(fs.root)).nlink, 1n);
  const directory = await fs.lookup(fs.root, bytes("m"));
  assert.equal(directory.attr.nlink, 1n);
  assert.equal((await fs.getattr(directory.ino, undefined, { expected: directory.attr.revision! })).nlink, 1n);
  assert.equal((await fs.setattr!(directory.ino, { mode: 0o750 })).nlink, 1n);
  assert.equal(highRead.mock.calls.length, 0);
  assert.equal(lowRead.mock.calls.length, 0);
  assert.equal((await statFusePath(upper, "/m")).nlink, 3n);
  assert.equal((await statFusePath(lower, "/m")).nlink, 4n);
});

test("overlay lower-only directory whiteouts do not expose the lower link count", async () => {
  const { fs, lower, upper } = fixture();
  await mkdirFusePath(lower, "/m");
  await mkdirFusePath(lower, "/m/hidden");
  await mkdirFusePath(lower, "/m/visible");
  await rmdirFusePath(fs, "/m/hidden");

  assert.deepEqual((await readFuseDirectory(fs, "/m")).map(entry => new TextDecoder().decode(entry.name)), ["visible"]);
  assert.equal((await statFusePath(fs, "/m")).nlink, 1n);
  assert.equal((await statFusePath(lower, "/m")).nlink, 4n);
  await assert.rejects(statFusePath(upper, "/m"), { code: "ENOENT" });
});

test("overlay directory creation and removal receipts preserve unlinked zero counts", async () => {
  const { fs, upper } = fixture();
  const directory = await fs.mkdir!(fs.root, bytes("created"), 0o755);
  assert.equal(directory.attr.nlink, 1n);
  assert.equal((await statFusePath(upper, "/created")).nlink, 2n);

  const removed = await fs.rmdir!(fs.root, bytes("created"), { returnReceipt: true });
  assert.ok(removed);
  assert.equal(removed.entry.nlink, 0n);
  assert.equal(removed.parent.nlink, 1n);
  assert.equal((await fs.getattr(directory.ino)).nlink, 0n);
});

test.each(["upper", "lower"] as const)("overlay preserves %s regular-file hardlink counts", async layer => {
  const { fs, upper, lower } = fixture();
  const backing = layer === "upper" ? upper : lower;
  await writeFuseFile(backing, "/file", bytes("data"));
  await linkFusePath(backing, "/file", "/alias");
  assert.equal((await statFusePath(fs, "/file")).nlink, 2n);
  assert.equal((await statFusePath(fs, "/alias")).nlink, 2n);
});
