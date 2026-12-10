import { mkdirFusePath, readFuseDirectory, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "@poe-code/safe-fs";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createS3FuseFileSystem, MockS3Client } from "../../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { MockDav } from "../../fs/webdav/mock.js";
import { seed, shellRun, trace } from "./helpers.js";

for (const backend of ["memory", "real", "readonly", "mount", "overlay", "s3-mock", "dav-mock"] as const) {
  test(`actual Shell ${backend}: apparent positive flow and allocation qualification`, async context => {
    let fs: FuseFileSystem = createMemoryFuseFileSystem();
    let s3: MockS3Client | undefined, dav: MockDav | undefined;
    if (backend === "real") {
      const root = await mkdtemp(fileURLToPath(new URL(".native-real-", import.meta.url)));
      context.after(() => rm(root, { recursive: true, force: true }));
      fs = await openRealFuseFileSystem(root);
      const real = fs;
      context.after(() => real.destroy());
    }
    if (backend === "s3-mock") {
      s3 = new MockS3Client({ buckets: ["du"], pageSize: 1 });
      fs = createS3FuseFileSystem({ transport: s3, bucket: "du", pageSize: 1 });
    }
    if (backend === "dav-mock") {
      dav = new MockDav(); fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: dav.fetch });
    }
    await seed(fs);
    if (backend === "readonly") fs = createReadOnlyFuseFileSystem(fs);
    if (backend === "mount") fs = createMountFuseFileSystem([{path:'/',core:fs,readOnly:false},{path:"/alias",core:fs,readOnly:false}]);
    if (backend === "overlay") fs = createOverlayFuseFileSystem({ lower: fs, upper: createMemoryFuseFileSystem() });
    const startS3 = s3?.requests.length ?? 0, startDav = dav?.requests.length ?? 0;
    const checked = trace(fs);
    const apparent = await shellRun(checked.fs, ["-bac", "tree"]);
    assert.equal(apparent.exitCode, 0, apparent.stderr);
    assert.equal(apparent.stdout, "3\ttree/a\n5\ttree/sub/b\n5\ttree/sub\n8\ttree\n8\ttotal\n");
    const allocated = await shellRun(checked.fs, ["-sc", "tree"]);
    if (backend === "real" && ["darwin", "linux"].includes(process.platform)) {
      assert.equal(allocated.exitCode, 0, allocated.stderr);
      assert.match(allocated.stdout, /^\d+\ttree\n\d+\ttotal\n$/u);
    } else {
      assert.equal(allocated.exitCode, 1); assert.equal(allocated.stdout, "");
      assert.match(allocated.stderr, /allocated bytes unknown/u);
    }
    assert.ok(checked.operations.every(method => ["access", "lookup", "getattr", "getpath", "forget", "opendir", "readdir", "releasedir", "sameInode", "destroy"].includes(method)));
    assert.ok(checked.calls.every(call => call.signal instanceof AbortSignal));
    if (s3) assert.ok(s3.requests.slice(startS3).every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
    if (dav) assert.ok(dav.requests.slice(startDav).every(request => request.init.method === "PROPFIND"));
  });
}

test("real allocation survives readonly/mount/overlay selected-entry wrappers", async context => {
  const root = await mkdtemp(fileURLToPath(new URL(".native-wrapper-", import.meta.url)));
  context.after(() => rm(root, { recursive: true, force: true }));
  const real = await openRealFuseFileSystem(root);
  context.after(() => real.destroy());
  await seed(real);
  const expected = await shellRun(real, ["-sB1", "tree"]);
  for (const fs of [createReadOnlyFuseFileSystem(real), createMountFuseFileSystem([{path:'/',core:real,readOnly:false}]), createOverlayFuseFileSystem({ lower: real, upper: createMemoryFuseFileSystem() })]) {
    const checked = trace(fs); const result = await shellRun(checked.fs, ["-sB1", "tree"]);
    assert.equal(result.exitCode, expected.exitCode); assert.equal(result.stdout, expected.stdout);
    assert.ok(checked.operations.every(method => ["access", "lookup", "getattr", "getpath", "forget", "opendir", "readdir", "releasedir", "sameInode", "destroy"].includes(method)));
  }
});

test("mount aliases sharing directory identity deduplicate unless count-links is set", async () => {
  const shared = createMemoryFuseFileSystem(); await mkdirFusePath(shared, "/dir");
  const extra = createMemoryFuseFileSystem(); await writeFuseFile(extra, "/new", new Uint8Array(7));
  const view = createMountFuseFileSystem([{path:'/',core:shared,readOnly:false},{path:"/dir/injected",core:extra,readOnly:false}]);
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:shared,readOnly:false},{path:"/second",core:view,readOnly:false}]);
  const result = await shellRun(fs, ["-bsc", "/first/dir", "/second/dir"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "0\t/first/dir\n0\ttotal\n");
  const independent = await shellRun(fs, ["-blsc", "/first/dir", "/second/dir"]);
  assert.equal(independent.exitCode, 0, independent.stderr);
  assert.equal(independent.stdout, "0\t/first/dir\n7\t/second/dir\n7\ttotal\n");
});

test("native Overlay metadata-only DU and destruction leave no staging entries", async () => {
  const upper = createMemoryFuseFileSystem();
  const mutations: string[] = [];
  for (const key of ["write", "append", "create", "createAnonymous", "mkdir", "unlink", "rmdir", "removeRecursive", "removeTree", "rename", "symlink", "link", "setattr", "publish", "publishBatch", "publishSymlink"]) {
    const operation: unknown = Reflect.get(upper, key);
    if (typeof operation !== "function") continue;
    Reflect.set(upper, key, (...args: unknown[]) => {
      mutations.push(key);
      return Reflect.apply(operation, upper, args);
    });
  }
  const overlay = createOverlayFuseFileSystem({ upper, lower: createMemoryFuseFileSystem() });
  await mkdirFusePath(overlay, "/tree");
  const before = await readFuseDirectory(upper, "/");
  assert.deepEqual(before.map(entry => Buffer.from(entry.name).toString()), ["tree"]);
  mutations.length = 0;
  const checked = trace(overlay); const result = await shellRun(checked.fs, ["-bs", "tree"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(checked.calls.map(({ method, path }) => ({ method, path })), [
    { method: "lookup", path: "/tree" },
    { method: "lookup", path: "/tree" },
    { method: "opendir", path: "/tree" },
  ]);
  assert.ok(checked.calls.every(call => call.signal instanceof AbortSignal));
  assert.deepEqual(mutations, []);
  assert.deepEqual(await readFuseDirectory(upper, "/"), before);
  await overlay.destroy();
  assert.equal(mutations.length, 0, "native teardown must not mutate the namespace");
  assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => Buffer.from(entry.name).toString()), ["tree"]);
});
