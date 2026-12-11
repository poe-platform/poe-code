import { mkdirFusePath, rmdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { agentCommands, FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, Shell, type FsOptions } from "../../../src/index.js";

function snapshotBackend(storage: FuseFileSystem, remove?: FuseFileSystem["rmdir"]): FuseFileSystem {
  const getattr = storage.getattr.bind(storage);
  storage.getattr = async (...args) => {
    const attr = await getattr(...args);
    return attr.type === "directory" ? { ...attr, snapshotRmdir: true } : attr;
  };
  if (remove) storage.rmdir = remove;
  return storage;
}

test("mount advertises snapshot rmdir through flattened nested mounts without weakening strict paths", async () => {
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  const strict = createMemoryFuseFileSystem();
  await mkdirFusePath(strict, "/strict/child", { recursive: true });
  const inner = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/snapshot",core:snapshotBackend(storage),readOnly:false}]);
  const outer = createMountFuseFileSystem([{path:'/',core:strict,readOnly:false},{path:"/nested",core:inner,readOnly:false}]);
  assert.equal((await statFusePath(inner, "/snapshot")).snapshotRmdir, true);
  assert.equal((await statFusePath(outer, "/nested/snapshot")).snapshotRmdir, true);
  assert.notEqual((await statFusePath(outer, "/strict")).snapshotRmdir, true);
  await rmdirFusePath(outer, "/nested/snapshot/empty");
  await assert.rejects(statFusePath(storage, "/empty"), { code: "ENOENT" });
  await assert.rejects(rmdirFusePath(outer, "/strict"), { code: "ENOTEMPTY" });
  await assert.rejects(rmdirFusePath(outer, "/nested/snapshot"), { code: "EBUSY" });
  assert.equal((await statFusePath(strict, "/strict/child")).type, "directory");
});

test("mount re-observes snapshot removal support for the routed directory", async () => {
  const storage = createMemoryFuseFileSystem();
  const getattr = storage.getattr.bind(storage);
  let snapshot = false;
  storage.getattr = async (...args) => ({ ...await getattr(...args), snapshotRmdir: snapshot });
  const outer = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/dynamic", core: storage, readOnly: false },
  ]);
  await mkdirFusePath(storage, "/empty");
  assert.equal((await statFusePath(outer, "/dynamic")).snapshotRmdir, false);
  snapshot = true;
  assert.equal((await statFusePath(outer, "/dynamic")).snapshotRmdir, true);
  await rmdirFusePath(outer, "/dynamic/empty");
  await assert.rejects(statFusePath(storage, "/empty"), { code: "ENOENT" });
  snapshot = false;
  assert.equal((await statFusePath(outer, "/dynamic")).snapshotRmdir, false);
});

test("mount actual Shell preserves a late child after snapshot delegate success", async () => {
  for (const command of ["rmdir", "rm -d"]) {
    const storage = createMemoryFuseFileSystem();
    await mkdirFusePath(storage, "/empty");
    let removals = 0;
    const backend = snapshotBackend(storage);
    backend.rmdir = async (_parent, name, options) => {
      assert.ok(options?.signal);
      assert.equal(new TextDecoder().decode(name), "empty");
      removals++;
      await writeFuseFile(storage, "/empty/late", new Uint8Array([0, 128, 255]), options);
    };
    const filesystem = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:backend,readOnly:false}]);
    const shell = new Shell({ fs: filesystem }).use(agentCommands());
    try {
      assert.equal((await statFusePath(filesystem, "/disk")).snapshotRmdir, true);
      const result = await shell.exec(`${command} /disk/empty`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(removals, 1);
      assert.deepEqual(await readFuseFile(filesystem, "/disk/empty/late"), new Uint8Array([0, 128, 255]));
    } finally {
      await shell.dispose();
    }
  }
});

test("snapshot mount propagates provider errors and pre-aborted errno-shaped reasons", async () => {
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  const controller = new AbortController();
  const options: FsOptions = { signal: controller.signal };
  const failure = new FsError("EACCES", { path: "/empty" });
  let calls = 0;
  const filesystem = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:snapshotBackend(storage, async (parent, name, received) => {
      calls++;
      assert.equal(parent, storage.root);
      assert.deepEqual(name, new TextEncoder().encode("empty"));
      assert.ok(received?.signal);
      throw failure;
    }),readOnly:false}]);
  await assert.rejects(rmdirFusePath(filesystem, "/disk/empty", options), error => error instanceof FsError
    && error.code === "EACCES" && error.path === "/disk/empty"
    && error.cause instanceof FsError && error.cause.path === "/disk/empty" && error.cause.cause === failure);
  const reason = new FsError("ENOENT");
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(filesystem, "/disk/empty", options), error => error === reason);
  assert.equal(calls, 1);
  assert.equal((await statFusePath(storage, "/empty")).type, "directory");
});
