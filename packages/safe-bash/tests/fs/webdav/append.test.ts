import { writeFuseFile, readFuseFile, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { MockDav } from "./mock.js";

const baseUrl = "https://example.test/dav/";

test("native append creates and appends binary slices; ax exclusively creates", async () => {
  const mock = new MockDav();
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch });
  await writeFuseFile(fs, "/file", new Uint8Array([0, 255]), { flag: "a" });
  await writeFuseFile(fs, "/file", new Uint8Array([9, 128, 13, 9]).subarray(1, 3), { flag: "a" });
  await writeFuseFile(fs, "/file", new Uint8Array(), { flag: "a" });
  assert.deepEqual(await readFuseFile(fs, "/file"), new Uint8Array([0, 255, 128, 13]));
  await writeFuseFile(fs, "/exclusive", new Uint8Array([7]), { flag: "ax" });
  await assert.rejects(writeFuseFile(fs, "/exclusive", new Uint8Array([8]), { flag: "ax" }), { code: "EEXIST" });
  assert.deepEqual(await readFuseFile(fs, "/exclusive"), new Uint8Array([7]));
  await mkdirFusePath(fs, "/directory");
  await assert.rejects(writeFuseFile(fs, "/directory", new Uint8Array(), { flag: "a" }), { code: "EISDIR" });
  await assert.rejects(writeFuseFile(fs, "/file/child", new Uint8Array(), { flag: "a" }), { code: "ENOTDIR" });
  await assert.rejects(writeFuseFile(fs, "/file/", new Uint8Array(), { flag: "a" }), { code: "ENOTDIR" });
});

for (const race of ["create", "update", "delete", "directory"] as const) {
  test(`append protects against ${race} between read and PUT`, async () => {
    const mock = new MockDav();
    if (race !== "create") mock.files.set("/file", new Uint8Array([1]));
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
      if (init.method === "PUT") {
        if (race === "delete") mock.files.delete("/file");
        else mock.files.set("/file", race === "directory" ? null : new Uint8Array([9]));
      }
      return mock.fetch(url, init);
    } });
    await assert.rejects(writeFuseFile(fs, "/file", new Uint8Array([2]), { flag: "a" }), { code: race === "create" ? "EEXIST" : "EAGAIN" });
    assert.deepEqual(mock.files.get("/file"), race === "delete" ? undefined : race === "directory" ? null : new Uint8Array([9]));
  });
}

for (const etag of [null, 'W/"weak"', '"bad tag"', '"one", "two"']) {
  test(`append refuses unavailable or non-strong validator ${etag}`, async () => {
    const mock = new MockDav();
    mock.files.set("/file", new Uint8Array([1]));
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
      if (init.method === "GET") return new Response(new Uint8Array([1]), { headers: etag === null ? {} : { ETag: etag } });
      return mock.fetch(url, init);
    } });
    await assert.rejects(writeFuseFile(fs, "/file", new Uint8Array([2]), { flag: "a" }), { code: "ENOTSUP" });
    assert.equal(mock.requests.some((request) => request.init.method === "PUT"), false);
  });
}

test("append bounds combined bytes and honors cancellation", async () => {
  const mock = new MockDav();
  mock.files.set("/file", new Uint8Array([1, 2]));
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch, maxResponseBytes: 2 });
  await assert.rejects(writeFuseFile(fs, "/file", new Uint8Array([3]), { flag: "a" }), { code: "EFBIG" });
  const reason = new Error("cancel append");
  await assert.rejects(writeFuseFile(fs, "/file", new Uint8Array(), { flag: "a", signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal(mock.requests.some((request) => request.init.method === "PUT"), false);
});
