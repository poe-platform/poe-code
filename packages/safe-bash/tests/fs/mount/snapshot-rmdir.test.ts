import { mkdirFusePath, rmdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { agentCommands, FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, Shell, type FsOptions } from "../../../src/index.js";

function forwarding(current: () => FuseFileSystem): FuseFileSystem {
  return new Proxy({} as FuseFileSystem, {
    get(_target, property) {
      const backend = current();
      const value: unknown = Reflect.get(backend, property);
      return typeof value === "function" ? value.bind(backend) : value;
    },
  });
}

function snapshotBackend(storage: ReturnType<typeof createMemoryFuseFileSystem>, remove?: FuseFileSystem["rmdir"]): FuseFileSystem {
  return new Proxy(storage, {
    get(target, property) {
      if (property === "capabilities") return { ...target.capabilities, snapshotRmdir: true };
      if (property === "rmdir" && remove) return remove;
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("mount advertises snapshot rmdir through flattened nested mounts without weakening strict paths", async () => {
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  const strict = createMemoryFuseFileSystem();
  await mkdirFusePath(strict, "/strict/child", { recursive: true });
  const inner = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/snapshot",core:snapshotBackend(storage),readOnly:false}]);
  const outer = createMountFuseFileSystem([{path:'/',core:strict,readOnly:false},{path:"/nested",core:inner,readOnly:false}]);
  assert.equal(inner.capabilities.snapshotRmdir, true);
  assert.equal(outer.capabilities.snapshotRmdir, true);
  assert.ok(Object.isFrozen(outer.capabilities));
  await rmdirFusePath(outer, "/nested/snapshot/empty");
  await assert.rejects(statFusePath(storage, "/empty"), { code: "ENOENT" });
  await assert.rejects(rmdirFusePath(outer, "/strict"), { code: "ENOTEMPTY", path: "/strict", syscall: "rmdir" });
  await assert.rejects(rmdirFusePath(outer, "/nested/snapshot"), { code: "EBUSY" });
  assert.equal((await statFusePath(strict, "/strict/child")).type, "directory");
});

test("mount live profile tracks a snapshot mount added behind an existing routed host facade", async () => {
  const strict = createMemoryFuseFileSystem();
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  let current: FuseFileSystem = createMountFuseFileSystem([{path:'/',core:strict,readOnly:false}]);
  const outer = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/dynamic",core:forwarding(() => current),readOnly:false}]);
  const capabilities = outer.capabilities;
  assert.notEqual(capabilities.snapshotRmdir, true);
  current = createMountFuseFileSystem([{path:'/',core:strict,readOnly:false},{path:"/added",core:snapshotBackend(storage),readOnly:false}]);
  assert.equal(capabilities.snapshotRmdir, true, "an already retained capabilities object stays truthful");
  await rmdirFusePath(outer, "/dynamic/added/empty");
  await assert.rejects(statFusePath(storage, "/empty"), { code: "ENOENT" });
  current = createMountFuseFileSystem([{path:'/',core:strict,readOnly:false}]);
  assert.notEqual(capabilities.snapshotRmdir, true);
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
      assert.equal(filesystem.capabilities.snapshotRmdir, true);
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

test("snapshot mount retains signal identity, error paths and pre-aborted errno-shaped reasons", async () => {
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  const controller = new AbortController();
  const options: FsOptions = { signal: controller.signal };
  let calls = 0;
  const filesystem = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:snapshotBackend(storage, async (_path, received) => {
      calls++;
      assert.equal(received, options);
      throw new FsError("EACCES", { path: "/empty" });
    }),readOnly:false}]);
  await assert.rejects(rmdirFusePath(filesystem, "/disk/empty", options), { code: "EACCES", syscall: "rmdir", path: "/disk/empty" });
  const reason = new FsError("ENOENT");
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(filesystem, "/disk/empty", options), error => error === reason);
  assert.equal(calls, 1);
  assert.equal((await statFusePath(storage, "/empty")).type, "directory");
});
