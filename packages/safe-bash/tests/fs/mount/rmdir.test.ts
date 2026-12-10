import { rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import type { FsOptions } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

const bytes = new TextEncoder().encode("preserved descendant");

function errorCode(code: string, path: string) {
  return (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    assert.equal(error.syscall, "rmdir");
    assert.equal(error.path, path);
    return true;
  };
}

test("mount rmdir routes nested mounts with the original signal and no rm fallback", async () => {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let calls = 0;
  class Backing extends createMemoryFuseFileSystem {
    override async rm(): Promise<never> { assert.fail("rm fallback"); }
    override async rmdir(path: string, received?: FsOptions): Promise<void> {
      calls++;
      assert.equal(path, "/empty");
      assert.equal(received, options);
      return super.rmdir(path, received);
    }
  }
  const backing = new Backing();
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
    await assert.rejects(mount.rmdir(path), errorCode(code, path));
    assert.deepEqual(await readFuseFile(backing, "/tree/deep/file"), bytes);
    assert.deepEqual(await readFuseFile(backing, "/file"), bytes);
    assert.equal(await readlinkFusePath(backing, "/link"), "/empty");
  });
}

test("mount rmdir preserves a child created at the delegate boundary", async () => {
  class Backing extends createMemoryFuseFileSystem {
    override async rm(): Promise<never> { assert.fail("rm fallback"); }
    override async rmdir(path: string, options?: FsOptions): Promise<void> {
      await this.writeFile(`${path}/child`, bytes);
      return super.rmdir(path, options);
    }
  }
  const backing = new Backing();
  await mkdirFusePath(backing, "/empty");
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:backing,readOnly:false}]);
  await assert.rejects(rmdirFusePath(mount, "/disk/empty"), errorCode("ENOTEMPTY", "/disk/empty"));
  assert.deepEqual(await readFuseFile(mount, "/disk/empty/child"), bytes);
});

test("mount rmdir missing provider support fails ENOTSUP without inspecting children or using rm", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/empty");
  const provider = new Proxy(backing, {
    get(target, property) {
      if (property === "rmdir") return undefined;
      if (property === "rm" || property === "readdir") return () => assert.fail(`unexpected ${property}`);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const mount = createMountFuseFileSystem([{path:'/',core:provider,readOnly:false}]);
  await assert.rejects(rmdirFusePath(mount, "/empty"), errorCode("ENOTSUP", "/empty"));
  assert.equal((await statFusePath(backing, "/empty")).type, "directory");
});

test("mount rmdir respects readonly mounts and protected synthetic ancestors", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/empty");
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/ancestor/disk",core:createReadOnlyFuseFileSystem(backing),readOnly:false}]);
  await assert.rejects(rmdirFusePath(mount, "/ancestor/disk/empty"), errorCode("EROFS", "/ancestor/disk/empty"));
  await assert.rejects(rmdirFusePath(mount, "/ancestor"), errorCode("EBUSY", "/ancestor"));
  assert.equal((await statFusePath(backing, "/empty")).type, "directory");
});

test("mount rmdir propagates arbitrary delegate failures and cancellation without effects", async () => {
  const controller = new AbortController();
  let calls = 0;
  class Backing extends createMemoryFuseFileSystem {
    override async rmdir(): Promise<never> { calls++; throw new FsError("EIO"); }
  }
  const backing = new Backing();
  await mkdirFusePath(backing, "/empty");
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/disk",core:backing,readOnly:false}]);
  await assert.rejects(rmdirFusePath(mount, "/disk/empty"), errorCode("EIO", "/disk/empty"));
  assert.equal(calls, 1);
  const reason = new Error("cancel mounted directory removal");
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(mount, "/disk/empty", { signal: controller.signal }), (error) => error === reason);
  assert.equal(calls, 1);
  assert.equal((await statFusePath(backing, "/empty")).type, "directory");
});
