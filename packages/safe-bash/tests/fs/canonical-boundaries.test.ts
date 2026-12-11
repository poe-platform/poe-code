import { linkFusePath, mkdirFusePath, removeFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import * as canonical from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../src/fs/readonly/index.js";
import { MockS3Client, createS3FuseFileSystem, createS3Transport } from "../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../src/fs/webdav/index.js";
import { runCopy } from "./mount/identity-authority-review/implementation/support.js";
import { MockDav } from "./webdav/mock.js";
import { deferred } from "./conformance/fixtures.js";
import { compareEntries } from "./public-comparison.js";

test("canonical public API does not expose authority writers or observation readers", () => {
  for (const name of ["registerFuseIdentity", "resolveFuseIdentity", "registerEntryAuthority", "registerEntryView", "registerOwnedResourceResponse", "recordS3Stat", "getOwnedS3Entry", "getOwnedWebDavEntry"]) {
    assert.equal(Object.hasOwn(canonical, name), false, name);
  }
});

test("cloned S3 metadata cannot acquire proof or authorize an existing-target overwrite", async () => {
  const store = new MockS3Client({ buckets: ["bucket"] });
  const transport = createS3Transport(store, store.capabilities);
  transport.headObject = async (input, options) => ({ ...await store.headObject(input, options) });
  const remote = createS3FuseFileSystem({ bucket: "bucket", transport });
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", new Uint8Array([1, 2]));
  await writeFuseFile(remote, "/target", new Uint8Array([3, 4]));
  const start = store.requests.length;
  const mounted = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/local",core:memory,readOnly:false},{path:"/remote",core:remote,readOnly:false}]);
  assert.equal(await compareEntries(memory, "/source", remote, "/target"), "unknown");
  const copy = await runCopy(mounted, "/local/source", "/remote/target");
  assert.equal(copy.exitCode, 1);
  assert.match(copy.stderr, /ENOTSUP/u);
  assert.ok(store.requests.slice(start).length > 0);
  assert.ok(store.requests.slice(start).every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
  assert.deepEqual(await readFuseFile(memory, "/source"), new Uint8Array([1, 2]));
  assert.deepEqual(await readFuseFile(remote, "/target"), new Uint8Array([3, 4]));
});

test("independent canonical and shell wrappers preserve nested aliases and readonly enforcement", async () => {
  const store = createMemoryFuseFileSystem();
  await mkdirFusePath(store, "/dir");
  await writeFuseFile(store, "/dir/file", new Uint8Array([65]));
  await linkFusePath(store, "/dir/file", "/dir/hardlink");
  const inner = canonical.createMountFuseFileSystem([{ path: "/", core: store, readOnly: false }]);
  const outer = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:inner,readOnly:false},{path:"/right",core:createReadOnlyFuseFileSystem(store),readOnly:false}]);
  assert.equal(await compareEntries(outer, "/left/dir/file", outer, "/right/dir/hardlink"), "same");
  await assert.rejects(writeFuseFile(outer, "/right/dir/file", new Uint8Array()), { code: "EROFS" });
  const copy = await runCopy(outer, "/right/dir/file", "/left/dir/hardlink");
  assert.equal(copy.exitCode, 1);
  assert.match(copy.stderr, /same file/u);
  assert.deepEqual(await readFuseFile(store, "/dir/file"), new Uint8Array([65]));
});

test("canonical overlay whiteouts do not delete lower data through shell readonly views", async () => {
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", new Uint8Array([65]));
  const upper = canonical.createMemoryFuseFileSystem();
  const overlay = canonical.createOverlayFuseFileSystem({ lower: createReadOnlyFuseFileSystem(lower), upper });
  await removeFusePath(overlay, "/file");
  await assert.rejects(statFusePath(overlay, "/file"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(lower, "/file"), new Uint8Array([65]));
  await writeFuseFile(overlay, "/file", new Uint8Array([66]));
  assert.deepEqual(await readFuseFile(overlay, "/file"), new Uint8Array([66]));
  assert.deepEqual(await readFuseFile(lower, "/file"), new Uint8Array([65]));
});

test("public WebDAV resource IDs identify aliases across clients without granting local storage authority", async () => {
  const service = new MockDav();
  service.files.set("/file", Uint8Array.of(65));
  service.files.set("/other", Uint8Array.of(65));
  const first = createWebDavFuseFileSystem({ baseUrl: "https://one.invalid/dav/", fetch: service.createFetch() });
  const second = canonical.createWebDavFuseFileSystem({ baseUrl: "https://two.invalid/dav/", fetch: service.createFetch() });
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", Uint8Array.of(65));
  assert.equal(await compareEntries(first, "/file", second, "/file"), "same");
  assert.equal(await compareEntries(first, "/file", second, "/other"), "distinct");
  assert.equal(await compareEntries(first, "/file", memory, "/file"), "unknown");
  assert.ok(service.requests.every(request => request.init.method === "PROPFIND"));
});

test("concurrent retained comparisons finish independently and preserve caller cancellation", async () => {
  const service = new MockDav();
  service.files.set("/file", Uint8Array.of(1));
  const other = createWebDavFuseFileSystem({ baseUrl: "https://comparison.invalid/dav/", fetch: service.createFetch() });
  const both = deferred<void>();
  let entered = 0;
  const first = createWebDavFuseFileSystem({ baseUrl: "https://comparison.invalid/dav/", fetch: async (url, init) => {
    const body = init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init.body);
    if (body.includes("resource-id")) {
      if (++entered === 2) both.resolve(undefined);
      await both.promise;
    }
    return service.fetch(url, init);
  } });
  assert.deepEqual(await Promise.all([compareEntries(first, "/file", other, "/file"),
    compareEntries(first, "/file", other, "/file")]), ["same", "same"]);
  assert.equal(entered, 2);
  for (const reason of [new canonical.FsError("ENOENT"), false]) {
    const start = service.requests.length;
    await assert.rejects(compareEntries(first, "/file", other, "/file", { signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.equal(service.requests.length, start);
  }
});
