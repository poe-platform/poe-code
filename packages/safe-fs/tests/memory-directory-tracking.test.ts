import assert from "node:assert/strict";
import { test, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { mkdirFusePath, renameFusePath, rmdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";

test("retained directory identities follow ancestor moves and moves into new parents", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/a/child", { recursive: true });
  await mkdirFusePath(fs, "/b/new", { recursive: true });
  await symlinkFusePath(fs, "/a/child", "/alias");
  const reference = await resolveFusePath(fs, "/alias");
  assert.equal(new TextDecoder().decode((await fs.getpath!(reference.ino)).bytes()), "/a/child");
  await renameFusePath(fs, "/a", "/b/new/moved");
  assert.equal(new TextDecoder().decode((await fs.getpath!(reference.ino)).bytes()), "/b/new/moved/child");
  await renameFusePath(fs, "/b", "/final");
  assert.equal(new TextDecoder().decode((await fs.getpath!(reference.ino)).bytes()), "/final/new/moved/child");
  await mkdirFusePath(fs, "/a/child", { recursive: true });
  await renameFusePath(fs, "/a", "/other");
  assert.equal(new TextDecoder().decode((await fs.getpath!(reference.ino)).bytes()), "/final/new/moved/child");
  await reference.forget();
});

test("failed renames and recycled directories cannot retarget a retained inode", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/a");
  await mkdirFusePath(fs, "/occupied/child", { recursive: true });
  const reference = await resolveFusePath(fs, "/a");
  await assert.rejects(renameFusePath(fs, "/a", "/occupied"), { code: "ENOTEMPTY" });
  assert.equal(new TextDecoder().decode((await fs.getpath!(reference.ino)).bytes()), "/a");
  await rmdirFusePath(fs, "/a");
  await mkdirFusePath(fs, "/a");
  await renameFusePath(fs, "/a", "/replacement");
  await assert.rejects(fs.getpath!(reference.ino), { code: "ENOENT" });
  assert.equal((await fs.getattr(reference.ino)).nlink, 0n);
  const replacement = await resolveFusePath(fs, "/replacement");
  assert.notEqual(reference.ino, replacement.ino);
  await replacement.forget();
  await reference.forget();
});

test("retained directories survive moves through device and scoped views", async () => {
  const fs = createMemoryFuseFileSystem();
  const devices = createDeviceFuseFileSystem(fs);
  let charges = 0;
  const view = scopeFuseFileSystem(devices, () => { charges++; }, new AbortController().signal);
  onTestFinished(async () => { await view.destroy(); await devices.destroy(); await fs.destroy(); });
  await mkdirFusePath(fs, "/a");
  const reference = await resolveFusePath(view, "/a");
  assert.ok(charges > 0);
  const before = charges;
  assert.equal(new TextDecoder().decode((await view.getpath!(reference.ino)).bytes()), "/a");
  assert.ok(charges > before);
  await assert.rejects(resolveFusePath(view, "/missing"), { code: "ENOENT" });
  await renameFusePath(fs, "/a", "/b");
  assert.equal(new TextDecoder().decode((await view.getpath!(reference.ino)).bytes()), "/b");
  await reference.forget();
});
