import { rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

const bytes = new TextEncoder().encode("preserved descendant");

test("mount rmdir routes nested mounts with the caller cancellation and no unlink fallback", async () => {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let calls = 0;
  const backing = createMemoryFuseFileSystem();
  const rmdir = backing.rmdir!.bind(backing);
  backing.unlink = async () => assert.fail("unlink fallback");
  backing.rmdir = async (parent, name, received) => {
    calls++;
    assert.equal(parent, backing.root);
    assert.deepEqual(name, new TextEncoder().encode("empty"));
    assert.ok(received?.signal);
    const result = await rmdir(parent, name, received);
    controller.abort();
    assert.equal(received.signal.aborted, true);
    return result;
  };
  await mkdirFusePath(backing, "/empty");
  const nested = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/deep",core:backing,readOnly:false}]);
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:nested,readOnly:false}]);
  await rmdirFusePath(mount, "/disk/deep/empty/", options);
  assert.equal(calls, 1);
  await assert.rejects(statFusePath(backing, "/empty"), { code: "ENOENT" });
});

for (const [path, code] of [["/disk/missing", "ENOENT"], ["/disk/file", "ENOTDIR"],
  ["/disk/link", "ENOTDIR"], ["/disk/link/", "ENOTDIR"], ["/disk/tree", "ENOTEMPTY"],
  ["/disk", "EBUSY"], ["/disk/empty/.", "EINVAL"]] as const) {
  test(`mount rmdir ${path} reports ${code} and preserves descendants`, async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/tree/deep", { recursive: true });
    await writeFuseFile(backing, "/tree/deep/file", bytes);
    await writeFuseFile(backing, "/file", bytes);
    await mkdirFusePath(backing, "/empty");
    await symlinkFusePath(backing, "/empty", "/link");
    const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:backing,readOnly:false}]);
    await assert.rejects(rmdirFusePath(mount, path), { code });
    assert.deepEqual(await readFuseFile(backing, "/tree/deep/file"), bytes);
    assert.deepEqual(await readFuseFile(backing, "/file"), bytes);
    assert.equal(await readlinkFusePath(backing, "/link"), "/empty");
  });
}

test("mount rmdir preserves a child created at the delegate boundary", async () => {
  const backing = createMemoryFuseFileSystem();
  const rmdir = backing.rmdir!.bind(backing);
  backing.unlink = async () => assert.fail("unlink fallback");
  backing.rmdir = async (parent, name, options) => {
    await writeFuseFile(backing, "/empty/child", bytes);
    return rmdir(parent, name, options);
  };
  await mkdirFusePath(backing, "/empty");
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:backing,readOnly:false}]);
  await assert.rejects(rmdirFusePath(mount, "/disk/empty"), { code: "ENOTEMPTY" });
  assert.deepEqual(await readFuseFile(mount, "/disk/empty/child"), bytes);
});

test("mount rmdir missing provider support fails ENOTSUP without inspecting children or using rm", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/empty");
  const provider = new Proxy(backing, {
    get(target, property) {
      if (property === "rmdir") return undefined;
      if (property === "unlink" || property === "readdir") return () => assert.fail(`unexpected ${property}`);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const mount = createMountFuseFileSystem([{path:'/',core:provider,readOnly:false}]);
  await assert.rejects(rmdirFusePath(mount, "/empty"), { code: "ENOTSUP" });
  assert.equal((await statFusePath(backing, "/empty")).type, "directory");
});

test("mount rmdir respects readonly mounts and protected synthetic ancestors", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/empty");
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/ancestor/disk",core:createReadOnlyFuseFileSystem(backing),readOnly:false}]);
  await assert.rejects(rmdirFusePath(mount, "/ancestor/disk/empty"), { code: "EROFS" });
  await assert.rejects(rmdirFusePath(mount, "/ancestor"), { code: "EBUSY" });
  assert.equal((await statFusePath(backing, "/empty")).type, "directory");
});

test("mount rmdir propagates arbitrary delegate failures and cancellation without effects", async () => {
  const controller = new AbortController();
  let calls = 0;
  const backing = createMemoryFuseFileSystem();
  backing.rmdir = async () => { calls++; throw new FsError("EIO"); };
  await mkdirFusePath(backing, "/empty");
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:backing,readOnly:false}]);
  await assert.rejects(rmdirFusePath(mount, "/disk/empty"), { code: "EIO" });
  assert.equal(calls, 1);
  const reason = new Error("cancel mounted directory removal");
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(mount, "/disk/empty", { signal: controller.signal }), (error) => error === reason);
  assert.equal(calls, 1);
  assert.equal((await statFusePath(backing, "/empty")).type, "directory");
});
