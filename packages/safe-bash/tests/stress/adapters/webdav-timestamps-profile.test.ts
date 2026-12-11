import { readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../src/contracts/errors.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { binary } from "../../fs/conformance/fixtures.js";
import { MockDav } from "../../fs/webdav/mock.js";
import { PropertyDav, withLoopbackDav } from "../../fs/webdav/property-fixture.js";

function rejected(code: ErrnoCode): (error: unknown) => boolean {
  return error => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    assert.equal(error.path, "/file");
    return true;
  };
}

test("webdav: capable timestamp provider persists exact values over real fetch without rewriting bytes", async () => {
  const mock = new PropertyDav();
  const statuses: number[] = [];
  await withLoopbackDav(async (url, init) => {
    const result = await mock.fetch(url, init);
    if (init.method === "PROPPATCH") statuses.push(result.status);
    return result;
  }, async baseUrl => {
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch });
    await writeFuseFile(fs, "/file", binary);
    const tag = mock.base.etag("/file");
    const before = mock.base.requests.length;
    await setattrFusePath(fs, "/file", { atimeNs: 1234500000n, mtimeNs: -6789000000n });
    const mutations = mock.base.requests.slice(before).filter(request => request.init.method !== "PROPFIND");
    assert.deepEqual(mutations.map(request => request.init.method), ["PROPPATCH"]);
    assert.equal(mutations[0]!.headers.get("If-Match"), tag);
    assert.ok(!String(mutations[0]!.init.body).includes("getlastmodified"));
    assert.deepEqual(statuses, [207]);
    assert.deepEqual(JSON.parse(mock.properties.get("/file")!), {
      version: 1, type: "file", etag: tag, atimeMs: 1234.5, mtimeMs: -6789,
    });
    const fresh = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch });
    assert.ok(fresh.setattr);
    const stat = await statFusePath(fresh, "/file");
    assert.equal(stat.atimeNs, 1234500000n);
    assert.equal(stat.mtimeNs, -6789000000n);
    assert.deepEqual(await readFuseFile(fresh, "/file"), binary);
    assert.deepEqual((await readFuseDirectory(fresh, "/")).map(entry => new TextDecoder().decode(entry.name)), ["file"]);
  });
});

test("webdav: original provider's PROPPATCH 501 remains typed ENOTSUP with no fallback effects", async () => {
  const mock = new MockDav();
  mock.files.set("/file", binary.slice());
  const statuses: number[] = [];
  await withLoopbackDav(async (url, init) => {
    const result = await mock.fetch(url, init);
    if (init.method === "PROPPATCH") statuses.push(result.status);
    return result;
  }, async baseUrl => {
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch });
    const before = await statFusePath(fs, "/file");
    const count = mock.requests.length;
    await assert.rejects(setattrFusePath(fs, "/file", { atimeNs: 1000000n, mtimeNs: 2000000n }), rejected("ENOTSUP"));
    assert.deepEqual(statuses, [501]);
    assert.deepEqual(mock.requests.slice(count).map(request => request.init.method), ["PROPFIND", "PROPFIND", "PROPPATCH"]);
    assert.deepEqual(await statFusePath(fs, "/file"), before);
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
    assert.deepEqual([...mock.files.keys()], ["/", "/file"]);
    assert.ok(fs.setattr);
  });
});

for (const [status, code] of [[403, "EACCES"], [423, "EBUSY"], [424, "EIO"], [507, "ENOSPC"]] as const) {
  test(`webdav: timestamp property status ${status} preserves bytes and prior property`, async () => {
    const mock = new PropertyDav();
    mock.base.files.set("/file", binary.slice());
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
    await setattrFusePath(fs, "/file", { atimeNs: 10000000n, mtimeNs: 20000000n });
    const property = mock.properties.get("/file");
    const count = mock.base.requests.length;
    mock.propertyStatus = status;
    await assert.rejects(setattrFusePath(fs, "/file", { atimeNs: 30000000n, mtimeNs: 40000000n }), rejected(code));
    assert.deepEqual(mock.base.requests.slice(count).map(request => request.init.method), ["PROPFIND", "PROPFIND", "PROPPATCH"]);
    assert.equal(mock.properties.get("/file"), property);
    assert.deepEqual(mock.base.files.get("/file"), binary);
    const stat = await statFusePath(fs, "/file");
    assert.equal(stat.atimeNs, 10000000n);
    assert.equal(stat.mtimeNs, 20000000n);
  });
}

test("webdav: stale timestamp condition preserves competing bytes and prior property", async () => {
  const mock = new PropertyDav();
  mock.base.files.set("/file", binary.slice());
  const original = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
  await setattrFusePath(original, "/file", { atimeNs: 10000000n, mtimeNs: 20000000n });
  const property = mock.properties.get("/file");
  const winner = new Uint8Array([0, 71, 255]);
  const statuses: number[] = [];
  const racing = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    if (init.method === "PROPPATCH") mock.base.files.set("/file", winner);
    const result = await mock.fetch(url, init);
    if (init.method === "PROPPATCH") statuses.push(result.status);
    return result;
  } });
  await assert.rejects(setattrFusePath(racing, "/file", { atimeNs: 30000000n, mtimeNs: 40000000n }), rejected("EAGAIN"));
  assert.deepEqual(statuses, [412]);
  assert.equal(mock.properties.get("/file"), property);
  assert.deepEqual(await readFuseFile(original, "/file"), winner);
  assert.equal((await statFusePath(original, "/file")).atimeNs, 0n);
});

test("webdav: lost PROPPATCH acknowledgement reports EIO without pretending persisted effects rolled back", async () => {
  const mock = new PropertyDav();
  mock.base.files.set("/file", binary.slice());
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    const result = await mock.fetch(url, init);
    if (init.method === "PROPPATCH") {
      await result.body?.cancel();
      throw new Error("lost acknowledgement after property commit");
    }
    return result;
  } });
  await assert.rejects(setattrFusePath(fs, "/file", { atimeNs: 30000000n, mtimeNs: 40000000n }), rejected("EIO"));
  const fresh = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
  const stat = await statFusePath(fresh, "/file");
  assert.equal(stat.atimeNs, 30000000n);
  assert.equal(stat.mtimeNs, 40000000n);
  assert.deepEqual(await readFuseFile(fresh, "/file"), binary);
  assert.equal(mock.base.requests.filter(request => request.init.method === "PROPPATCH").length, 1);
});
