import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { openFuseFile, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const scoped of [false, true]) for (const mode of [0o000, 0o666, 0o111]) {
  test(`quota counts locked contents and permits unrelated mutations with mode ${mode.toString(8)}, scoped=${scoped}`, async () => {
    const raw = createMemoryFuseFileSystem();
    const backing = scoped ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal) : raw;
    const quota = createQuotaFuseFileSystem(backing, { maxBytes: 8 });
    try {
      await mkdirFusePath(quota, "/locked");
      await writeFuseFile(quota, "/locked/data", bytes("full"));
      await setattrFusePath(quota, "/locked", { mode });
      await writeFuseFile(quota, "/other", bytes("a"));
      await writeFuseFile(quota, "/other", bytes("b"), { flag: "a" });
      await setattrFusePath(quota, "/other", { size: 3n });
      const published = await quota.publish!(quota.root, bytes("published"), toByteSource("x"), { expected: null });
      await quota.forget(published.ino, 1);
      await assert.rejects(writeFuseFile(quota, "/overflow", bytes("x")), { code: "ENOSPC" });
      assert.equal((await statFusePath(quota, "/locked")).mode! & 0o777, mode);
      if (!(mode & 0o400)) await assert.rejects(readFuseDirectory(quota, "/locked"), { code: "EACCES" });
      if (!(mode & 0o100)) await assert.rejects(readFuseFile(quota, "/locked/data"), { code: "EACCES" });
      await assert.rejects(writeFuseFile(quota, "/locked/new", bytes("x")), { code: "EACCES" });
      await setattrFusePath(quota, "/locked", { mode: 0o755 });
      assert.deepEqual(await readFuseFile(quota, "/locked/data"), bytes("full"));
      assert.deepEqual(await readFuseFile(quota, "/other"), new Uint8Array([97, 98, 0]));
    } finally {
      await quota.destroy();
      if (scoped) await backing.destroy();
      await raw.destroy();
    }
  });

  test(`quota counts growth through a retained handle after an external permission change, mode ${mode.toString(8)}, scoped=${scoped}`, async () => {
    const raw = createMemoryFuseFileSystem();
    await mkdirFusePath(raw, "/locked");
    await writeFuseFile(raw, "/locked/data", bytes("a"));
    const backing = scoped ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal) : raw;
    const quota = createQuotaFuseFileSystem(backing, { maxBytes: 4 });
    const file = await openFuseFile(quota, "/locked/data", { flag: "r", access: "readwrite" });
    try {
      await setattrFusePath(raw, "/locked", { mode });
      await quota.append!(file.ino, file.fh, bytes("b"));
      await writeFuseFile(quota, "/other", bytes("cd"));
      await assert.rejects(quota.append!(file.ino, file.fh, bytes("e")), { code: "ENOSPC" });
      await setattrFusePath(quota, "/locked", { mode: 0o755 });
      assert.deepEqual(await readFuseFile(quota, "/locked/data"), bytes("ab"));
    } finally {
      await file.release();
      await quota.destroy();
      if (scoped) await backing.destroy();
      await raw.destroy();
    }
  });
}

test("quota metadata-only changes do not scan or require spare byte quota", async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/locked", { mode: 0 });
  await writeFuseFile(raw, "/file", bytes("oversized"));
  raw.opendir = async () => { throw new Error("metadata must not scan"); };
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 0, maxFileBytes: 0 });
  try {
    await setattrFusePath(quota, "/locked", { mode: 0o755 });
    await setattrFusePath(quota, "/file", { mode: 0o400 });
    assert.equal((await statFusePath(quota, "/locked")).mode! & 0o777, 0o755);
    assert.equal((await statFusePath(quota, "/file")).mode! & 0o777, 0o400);
  } finally { await quota.destroy(); await raw.destroy(); }
});

for (const mode of [0o000, 0o666]) test(`quota accepts directories created with mode ${mode.toString(8)}`, async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/existing", { mode });
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 1 });
  try {
    await mkdirFusePath(quota, "/new", { mode });
    await writeFuseFile(quota, "/file", bytes("x"));
    await setattrFusePath(quota, "/existing", { mode: 0o755 });
    await setattrFusePath(quota, "/new", { mode: 0o755 });
    assert.deepEqual(await readFuseFile(quota, "/file"), bytes("x"));
  } finally { await quota.destroy(); await raw.destroy(); }
});

test("quota counts locked mount aliases separately", async () => {
  const root = createMemoryFuseFileSystem(), storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/locked");
  await writeFuseFile(storage, "/locked/data", bytes("ab"));
  await setattrFusePath(storage, "/locked", { mode: 0 });
  const mounted = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/left", core: storage, readOnly: false },
    { path: "/right", core: storage, readOnly: false },
  ]);
  const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 5 });
  try {
    await writeFuseFile(quota, "/other", bytes("x"));
    await assert.rejects(writeFuseFile(quota, "/other", bytes("y"), { flag: "a" }), { code: "ENOSPC" });
    await assert.rejects(readFuseFile(quota, "/left/locked/data"), { code: "EACCES" });
    await setattrFusePath(quota, "/right/locked", { mode: 0o755 });
    assert.deepEqual(await readFuseFile(quota, "/left/locked/data"), bytes("ab"));
  } finally { await quota.destroy(); await mounted.destroy(); await root.destroy(); await storage.destroy(); }
});

for (const reason of [false, 0, "", null]) test(`quota metadata-only changes preserve cancellation ${String(reason)}`, async () => {
  const raw = createMemoryFuseFileSystem(), quota = createQuotaFuseFileSystem(raw, { maxBytes: 0 });
  const controller = new AbortController();
  class Options { get signal() { return controller.signal; } }
  try {
    controller.abort(reason);
    await assert.rejects(async () => quota.setattr!(quota.root, { mode: 0 }, undefined, new Options()), error => error === reason);
    assert.equal((await quota.getattr(quota.root)).mode! & 0o777, 0o755);
  } finally { await quota.destroy(); await raw.destroy(); }
});
