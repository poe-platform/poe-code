import { createNodeFsBridge } from "@poe-code/safe-fs/node";
import { mkdirFusePath, readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { MockDav } from "./mock.js";

const baseUrl = "https://example.test/dav/";

for (const method of ["MOVE", "COPY"] as const) {
  for (const overwritePolicy of ["lock", "etag"] as const) {
    test(`${method} replaces files with ${overwritePolicy} policy and native conditions`, async () => {
      const mock = new MockDav();
      mock.files.set("/source", new Uint8Array([0, 255]));
      mock.files.set("/destination", new Uint8Array([9]));
      const sourceTag = mock.etag("/source");
      const destinationTag = mock.etag("/destination");
      const fs = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch, overwritePolicy });
      await (method === "MOVE" ? renameFusePath(fs, "/source", "/destination") : createNodeFsBridge(fs).copyFile("/source", "/destination"));
      assert.deepEqual(mock.files.get("/destination"), new Uint8Array([0, 255]));
      assert.equal(mock.files.has("/source"), method === "COPY");
      const transfer = mock.requests.find((request) => request.init.method === (method === "COPY" ? "PUT" : "MOVE"))!;
      if (method === "COPY") {
        assert.equal(transfer.headers.get("If-Match"), destinationTag);
        assert.equal(mock.requests.find(request => request.init.method === "GET")!.headers.get("If-Match"), sourceTag);
      } else {
        assert.equal(transfer.headers.get("Overwrite"), "T");
        assert.equal(transfer.headers.get("If-Match"), sourceTag);
        assert.ok(transfer.headers.get("If")?.startsWith(`<${baseUrl}destination> (`));
        if (overwritePolicy === "etag") assert.equal(transfer.headers.get("If"), `<${baseUrl}destination> ([${destinationTag}])`);
      }
      assert.equal(mock.locks.size, 0);
    });
  }

  for (const change of ["file", "directory", "missing"] as const) {
    test(`${method} tagged ETag rejects destination ${change} race`, async () => {
      const mock = new MockDav();
      mock.files.set("/source", new Uint8Array([1]));
      mock.files.set("/destination", new Uint8Array([2]));
      const fs = createWebDavFuseFileSystem({ baseUrl, overwritePolicy: "etag", fetch: async (url, init) => {
        if (init.method === (method === "COPY" ? "PUT" : "MOVE")) {
          if (change === "missing") mock.files.delete("/destination");
          else mock.files.set("/destination", change === "directory" ? null : new Uint8Array([9]));
          if (change === "directory") mock.files.set("/destination/precious", new Uint8Array([8]));
        }
        return mock.fetch(url, init);
      } });
      await assert.rejects(method === "MOVE" ? renameFusePath(fs, "/source", "/destination") : createNodeFsBridge(fs).copyFile("/source", "/destination"), { code: "EAGAIN" });
      assert.deepEqual(mock.files.get("/source"), new Uint8Array([1]));
      assert.deepEqual(mock.files.get("/destination"), change === "missing" ? undefined : change === "directory" ? null : new Uint8Array([9]));
      if (change === "directory") assert.deepEqual(mock.files.get("/destination/precious"), new Uint8Array([8]));
    });
  }

  test(`${method} preserves a concurrent writer through native replacement protection`, async () => {
    const mock = new MockDav();
    mock.files.set("/source", new Uint8Array([1]));
    mock.files.set("/destination", new Uint8Array([2]));
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
      if (init.method === (method === "COPY" ? "PUT" : "MOVE")) {
        const competing = await mock.fetch(`${baseUrl}destination`, { method: "PUT", body: new Uint8Array([9]) });
        assert.equal(competing.status, method === "COPY" ? 204 : 423);
      }
      return mock.fetch(url, init);
    } });
    if (method === "MOVE") await renameFusePath(fs, "/source", "/destination");
    else await assert.rejects(createNodeFsBridge(fs).copyFile("/source", "/destination"), { code: "EAGAIN" });
    assert.deepEqual(mock.files.get("/destination"), new Uint8Array([method === "COPY" ? 9 : 1]));
    assert.equal(mock.locks.size, 0);
  });
}

test("directory replacement locks membership before emptiness check", async () => {
  const mock = new MockDav();
  mock.files.set("/source", null);
  mock.files.set("/source/child", new Uint8Array([1]));
  mock.files.set("/destination", null);
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    if (init.method === "MOVE") {
      const competing = await mock.fetch(`${baseUrl}destination/precious`, { method: "PUT", body: new Uint8Array([9]) });
      assert.equal(competing.status, 423);
    }
    return mock.fetch(url, init);
  } });
  await renameFusePath(fs, "/source", "/destination");
  assert.deepEqual(mock.files.get("/destination/child"), new Uint8Array([1]));
  assert.equal(mock.files.has("/source"), false);
  assert.equal(mock.locks.size, 0);
  const methods = mock.requests.map((request) => request.init.method);
  assert.ok(methods.indexOf("LOCK") < methods.indexOf("MOVE"));
});

for (const phase of ["before-lock", "after-list-expired"] as const) {
  test(`directory membership race ${phase} preserves the competing child`, async () => {
    const mock = new MockDav();
    mock.files.set("/source", null);
    mock.files.set("/destination", null);
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
      if ((phase === "before-lock" && init.method === "LOCK") || (phase === "after-list-expired" && init.method === "MOVE")) {
        for (const lock of mock.locks.values()) lock.expires = 0;
        assert.equal((await mock.fetch(`${baseUrl}destination/precious`, { method: "PUT", body: new Uint8Array([9]) })).status, 201);
      }
      return mock.fetch(url, init);
    } });
    await assert.rejects(renameFusePath(fs, "/source", "/destination"), { code: phase === "before-lock" ? "ENOTEMPTY" : "EAGAIN" });
    assert.deepEqual(mock.files.get("/destination/precious"), new Uint8Array([9]));
    assert.equal(mock.files.get("/source"), null);
    assert.equal(mock.locks.size, 0);
  });
}

test("locks are released on cancellation and partial MOVE failure", async () => {
  for (const cancel of [false, true]) {
    const mock = new MockDav();
    const controller = new AbortController();
    mock.files.set("/source", new Uint8Array([1]));
    mock.files.set("/destination", new Uint8Array([2]));
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
      if (init.method === "MOVE") {
        if (cancel) controller.abort();
        return new Response('<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/source</d:href><d:status>HTTP/1.1 403 Forbidden</d:status></d:response></d:multistatus>', { status: 207 });
      }
      return mock.fetch(url, init);
    } });
    await assert.rejects(renameFusePath(fs, "/source", "/destination", { signal: controller.signal }), { code: cancel ? "ECANCELED" : "EIO" });
    assert.equal(mock.locks.size, 0);
    assert.equal(mock.requests.at(-1)!.init.method, "UNLOCK");
    assert.equal(mock.requests.at(-1)!.init.signal!.aborted, false);
  }
});

test("lockless servers require explicit ETag file policy, never unsafe directory overwrite", async () => {
  const mock = new MockDav();
  mock.files.set("/source", new Uint8Array([1]));
  mock.files.set("/destination", new Uint8Array([2]));
  const transport = async (url: string, init: RequestInit): Promise<Response> => init.method === "LOCK" ? new Response(null, { status: 405 }) : mock.fetch(url, init);
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: transport });
  await assert.rejects(renameFusePath(fs, "/source", "/destination"), { code: "ENOTSUP" });
  const conditional = createWebDavFuseFileSystem({ baseUrl, fetch: transport, overwritePolicy: "etag" });
  await renameFusePath(conditional, "/source", "/destination");
  mock.files.set("/source", null);
  mock.files.set("/destination", null);
  await assert.rejects(renameFusePath(conditional, "/source", "/destination"), { code: "ENOTSUP" });
});

test("native loopback HTTP supports append, exclusive append and all replacement targets", async (context) => {
  const mock = new MockDav();
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      const result = await mock.fetch(`http://${request.headers.host}${request.url}`, {
        method: request.method!, headers, ...(chunks.length ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}),
      });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    })().catch((error: unknown) => response.destroy(error instanceof Error ? error : new Error(String(error))));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(async () => { const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed; });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const fs = createWebDavFuseFileSystem({ baseUrl: `http://127.0.0.1:${address.port}/dav/`, fetch: globalThis.fetch });
  await writeFuseFile(fs, "/source", new Uint8Array([1]), { flag: "a" });
  await writeFuseFile(fs, "/source", new Uint8Array([2]), { flag: "a" });
  await writeFuseFile(fs, "/destination", new Uint8Array([9]), { flag: "ax" });
  await createNodeFsBridge(fs).copyFile("/source", "/destination");
  await renameFusePath(fs, "/source", "/destination");
  assert.deepEqual(await readFuseFile(fs, "/destination"), new Uint8Array([1, 2]));
  await mkdirFusePath(fs, "/from");
  await mkdirFusePath(fs, "/to");
  await writeFuseFile(fs, "/from/child", new Uint8Array([8]));
  await renameFusePath(fs, "/from", "/to");
  assert.deepEqual(await readFuseFile(fs, "/to/child"), new Uint8Array([8]));
  assert.equal(mock.locks.size, 0);
});
