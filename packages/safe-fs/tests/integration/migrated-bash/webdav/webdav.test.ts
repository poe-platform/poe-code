import { createNodeFsBridge } from "../../../../src/node/filesystem.js";
import { accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, realpathFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "../../../../src/runtime-core.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { FsError } from "../../../../src/contracts/errors.js";
import type { FuseFileSystem } from "../../../../src/runtime-core.js";
import { createWebDavFuseFileSystem } from "../../../../src/fs/webdav/index.js";
import type { WebDavFetch } from "../../../../src/fs/webdav/index.js";
import { MockDav, multistatus, resource, xmlResponse } from "./mock.js";

function fixture() {
  const mock = new MockDav();
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
  return { mock, fs };
}

function withXml(xml: string, options: { maxXmlBytes?: number; maxEntries?: number; depth?: "1" } = {}) {
  const { depth, ...limits } = options;
  return createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (_url, init) =>
    xmlResponse(depth === "1" && new Headers(init.headers).get("Depth") === "0" ? multistatus(resource("/dav/", true)) : xml), ...limits });
}

test("implements FuseFileSystem and construction performs no request", async () => {
  const { fs, mock } = fixture();
  const contract: FuseFileSystem = fs;
  assert.equal(mock.requests.length, 0);
  assert.equal((await contract.getattr(contract.root)).permissions, false);
  assert.throws(() => createWebDavFuseFileSystem({ baseUrl: "https://example.test", fetch: undefined as unknown as WebDavFetch }), { code: "EINVAL" });
});

test("GET and PUT preserve empty and binary files, slices, and encoded names", async () => {
  const { fs, mock } = fixture();
  const data = new Uint8Array([99, 0, 255, 128, 13, 10, 7]).subarray(1, 6);
  const path = '/a &<>"雪#?%2e%2e';
  await writeFuseFile(fs, path, data);
  assert.deepEqual(await readFuseFile(fs, path), data);
  await writeFuseFile(fs, "/empty", new Uint8Array(), { flag: "wx" });
  assert.deepEqual(await readFuseFile(fs, "/empty", { maxBytes: 0 }), new Uint8Array());
  assert.equal(mock.requests.find((request) => request.init.method === "PUT")!.url, `https://example.test/dav/${encodeURIComponent(path.slice(1))}`);
  assert.deepEqual(await readFuseDirectory(fs, "/"), [
    { name: new TextEncoder().encode(path.slice(1)), type: "file", nextOffset: 1n },
    { name: new TextEncoder().encode("empty"), type: "file", nextOffset: 2n },
  ]);
});

test("stat, lstat, realpath and existence access map metadata explicitly", async () => {
  const { fs } = fixture();
  await writeFuseFile(fs, "hello", new Uint8Array([1, 2]));
  const stat = await statFusePath(fs, "/hello");
  assert.equal(stat.type, "file");
  assert.equal(stat.size, 2n);
  assert.equal(stat.mode, 0o100666);
  assert.equal(stat.atimeNs, 0n);
  assert.equal(stat.ctimeNs, 0n);
  assert.equal(stat.mtimeNs, BigInt(Date.parse("2026-08-26T12:00:00Z")) * 1000000n);
  assert.equal(stat.birthtimeNs, BigInt(Date.parse("2026-08-01T00:00:00Z")) * 1000000n);
  assert.deepEqual(await statFusePath(fs, "hello", { followFinal: false }), stat);
  await mkdirFusePath(fs, "/one");
  assert.equal(await realpathFusePath(fs, "/one/../hello"), "/hello");
  await accessFusePath(fs, "/hello");
  await assert.rejects(accessFusePath(fs, "/missing"), { code: "ENOENT" });
  await assert.rejects(readFuseDirectory(fs, "/hello"), { code: "ENOTDIR" });
  await assert.rejects(readFuseFile(fs, "/"), { code: "EISDIR" });
  await assert.rejects(writeFuseFile(fs, "/", new Uint8Array()), { code: "EISDIR" });
});

test("recursive MKCOL, directory MOVE, native file copy and recursive DELETE preserve resources", async () => {
  const { fs, mock } = fixture();
  await mkdirFusePath(fs, "/a/b", { recursive: true });
  await mkdirFusePath(fs, "/a/b", { recursive: true });
  await writeFuseFile(fs, "/a/b/file", new Uint8Array([9]));
  await createNodeFsBridge(fs).copyFile("/a/b/file", "/copied", 1);
  await renameFusePath(fs, "/a", "/moved");
  assert.deepEqual(await readFuseFile(fs, "/moved/b/file"), new Uint8Array([9]));
  await removeFusePath(fs, "/moved", { recursive: true });
  await removeFusePath(fs, "/absent", { force: true });
  assert.deepEqual(await readFuseDirectory(fs, "/"), [{ name: new TextEncoder().encode("copied"), type: "file", nextOffset: 1n }]);
  const copy = mock.requests.find(request => request.init.method === "PUT" && request.url.endsWith("/copied"))!;
  assert.equal(copy.headers.get("If-None-Match"), "*");
  const move = mock.requests.find((request) => request.init.method === "MOVE")!;
  assert.equal(move.headers.get("Depth"), "infinity");
  assert.equal(move.headers.get("Destination"), "https://example.test/dav/moved/");
  assert.equal(mock.requests.filter((request) => request.init.method === "MKCOL").length, 2);
});

test("safe writes, guarded destination overwrites, exclusive copies, directory mismatches, root protection", async () => {
  const { fs, mock } = fixture();
  await writeFuseFile(fs, "/a", new Uint8Array([1]));
  await writeFuseFile(fs, "/b", new Uint8Array([2]));
  await assert.rejects(writeFuseFile(fs, "/a", new Uint8Array(), { flag: "wx" }), { code: "EEXIST" });
  await assert.rejects(createNodeFsBridge(fs).copyFile("/a", "/b", 1), { code: "EEXIST" });
  await createNodeFsBridge(fs).copyFile("/a", "/b");
  assert.deepEqual(await readFuseFile(fs, "/b"), new Uint8Array([1]));
  await renameFusePath(fs, "/a", "/b");
  await assert.rejects(statFusePath(fs, "/a"), { code: "ENOENT" });
  assert.equal(mock.requests.filter((request) => ["COPY", "MOVE"].includes(request.init.method!)).every((request) => request.headers.has("If")), true);
  await writeFuseFile(fs, "/b", new Uint8Array([1]));
  assert.deepEqual(await readFuseFile(fs, "/b"), new Uint8Array([1]));
  await renameFusePath(fs, "/b", "/b");
  await assert.rejects(createNodeFsBridge(fs).copyFile("/b", "/b"), { code: "EINVAL" });
  await mkdirFusePath(fs, "/dir");
  await assert.rejects(createNodeFsBridge(fs).copyFile("/dir", "/copy"), { code: "EISDIR" });
  await assert.rejects(renameFusePath(fs, "/dir", "/dir/child"), { code: "EINVAL" });
  await assert.rejects(renameFusePath(fs, "/dir", "/b"), { code: "ENOTDIR" });
  await assert.rejects(renameFusePath(fs, "/b", "/dir"), { code: "EISDIR" });
  await assert.rejects(writeFuseFile(fs, "/dir", new Uint8Array()), { code: "EISDIR" });
  await assert.rejects(mkdirFusePath(fs, "/dir"), { code: "EEXIST" });
  await assert.rejects(mkdirFusePath(fs, "/b/child", { recursive: true }), { code: "ENOTDIR" });
  await assert.rejects(mkdirFusePath(fs, "/missing/child"), { code: "ENOENT" });
  await assert.rejects(mkdirFusePath(fs, "/"), { code: "EBUSY" });
  await mkdirFusePath(fs, "/", { recursive: true });
  await assert.rejects(removeFusePath(fs, "/", { force: true, recursive: true }), { code: "EBUSY" });
  await assert.rejects(renameFusePath(fs, "/", "/new"), { code: "EBUSY" });
  await assert.rejects(renameFusePath(fs, "/b", "/"), { code: "EBUSY" });
});

test("unsupported semantics fail without content mutation", async () => {
  const { fs, mock } = fixture();
  mock.files.set("/file", new Uint8Array([1, 2]));
  await Promise.all([
    writeFuseFile(fs, "/new", new Uint8Array(), { mode: 0o600 }),
    mkdirFusePath(fs, "/dir", { mode: 0o700 }), setattrFusePath(fs, "/file", { mode: 0o600 }),
    symlinkFusePath(fs, "/file", "/link"), linkFusePath(fs, "/file", "/link"),
    accessFusePath(fs, "/file", 2),
  ].map((promise) => assert.rejects(promise, { code: "ENOTSUP" })));
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(mock.files.get("/file"), new Uint8Array([1, 2]));
  await assert.rejects(readlinkFusePath(fs, "/file"), { code: "ENOTSUP" });
  await setattrFusePath(fs, "/file", { size: 0n });
  assert.deepEqual(await readFuseFile(fs, "/file"), new Uint8Array());
  await mkdirFusePath(fs, "/dir");
  await assert.rejects(removeFusePath(fs, "/dir"), { code: "EISDIR" });
  assert.equal(mock.requests.some((request) => request.init.method === "DELETE"), false);
});

for (const baseUrl of ["file:///dav", "https://user:password@example.test/dav", "https://example.test/dav?query",
  "https://example.test/dav#fragment", "https://example.test/dav?", "https://example.test/dav#",
  "https://example.test/a/../dav", "https://example.test/a/%2e%2e/dav",
  "https://example.test/dav/%2fescape", "https://example.test/dav/%5cescape", "https://example.test/dav//nested",
  "https://example.test/dav/%zz", "https://example.test/dav\\nested"]) {
  test(`rejects unsafe base URL ${baseUrl}`, () => {
    assert.throws(() => createWebDavFuseFileSystem({ baseUrl, fetch: async () => new Response() }), { code: "EINVAL" });
  });
}

test("explicit HTTPS credentials only; every request disables implicit credentials and redirects", async () => {
  const mock = new MockDav();
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav", fetch: mock.fetch, headers: { Authorization: "Bearer explicit", Cookie: "explicit=yes" } });
  await statFusePath(fs, "/");
  const request = mock.requests[0]!;
  assert.equal(request.headers.get("Authorization"), "Bearer explicit");
  assert.equal(request.headers.get("Cookie"), "explicit=yes");
  assert.equal(request.init.credentials, "omit");
  assert.equal(request.init.redirect, "manual");
  assert.equal(request.headers.get("Depth"), "0");
  assert.equal(request.headers.get("Cache-Control"), "no-cache");
  assert.throws(() => createWebDavFuseFileSystem({ baseUrl: "http://localhost/dav", fetch: mock.fetch, headers: { Authorization: "Basic secret" } }), { code: "EINVAL" });
  for (const header of ["Destination", "Host", "Depth", "If-None-Match", "Content-Length", "Proxy-Authorization"]) {
    assert.throws(() => createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav", fetch: mock.fetch, headers: { [header]: "unsafe" } }), { code: "EINVAL" });
  }
  const plain = fixture();
  await statFusePath(plain.fs, "/");
  assert.equal(plain.mock.requests[0]!.headers.has("Authorization"), false);
  assert.equal(plain.mock.requests[0]!.headers.has("Cookie"), false);
});

for (const path of ["/bad\0name", "/\ud800"]) {
  test(`rejects invalid caller path ${JSON.stringify(path)} before transport`, async () => {
    const { fs, mock } = fixture();
    await assert.rejects(statFusePath(fs, path), (error: unknown) => error instanceof FsError && ["EINVAL", "EACCES"].includes(error.code));
    assert.equal(mock.requests.length, 0);
  });
}

for (const path of ["../outside", "/../../outside", "/a/../../outside"]) {
  test(`parent traversal stays within the mounted DAV root: ${path}`, async () => {
    const { fs, mock } = fixture();
    mock.files.set("/a", null);
    mock.files.set("/outside", new Uint8Array([9]));
    assert.deepEqual(await readFuseFile(fs, path), new Uint8Array([9]));
    assert.ok(mock.requests.every(request => request.url.startsWith("https://example.test/dav/")));
  });
}

test("backslash is encoded as a filename byte and cannot escape the DAV root", async () => {
  const { fs, mock } = fixture();
  await assert.rejects(statFusePath(fs, "/bad\\name"), { code: "ENOENT" });
  assert.equal(mock.requests.at(-1)!.url, "https://example.test/dav/bad%5Cname");
});

for (const href of ["https://evil.test/dav/file", "https://example.test/other/file", "/dav-evil/file", "/dav/../file",
  "/dav/%2e%2e/file", "/dav/%2Foutside", "/dav/%5coutside", "/dav/%00name", "/dav/%zz",
  "/dav/file?query", "/dav/file#fragment", "/dav/file?", "/dav/file#", "//example.test/dav/file", "file", "/dav/sub/deep",
  "https://user:pass@example.test/dav/file", "/dav//file"]) {
  test(`rejects unconfined or ambiguous response href ${href}`, async () => {
    await assert.rejects(readFuseDirectory(withXml(multistatus(resource("/dav/", true), resource(href)), { depth: "1",  }), "/"), { code: "EACCES" });
  });
}

test("response namespaces, default namespace, entities and split successful/failed propstats", async () => {
  const xml = '<multistatus xmlns="DAV:" xmlns:evil="urn:evil"><evil:response><evil:href>/escape</evil:href></evil:response>'
    + '<response><href>/dav/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>'
    + '<response><href>/dav/a&amp;b%20&#x26;%20雪</href><propstat><prop><resourcetype/>'
    + '<getcontentlength>0</getcontentlength></prop><status>HTTP/1.1 &#50;00 OK</status></propstat>'
    + '<propstat><prop><getlastmodified/></prop><status>HTTP/1.1 404 Not Found</status></propstat></response></multistatus>';
  assert.deepEqual(await readFuseDirectory(withXml(xml, { depth: "1",  }), "/"), [{ name: new TextEncoder().encode("a&b & 雪"), type: "file", nextOffset: 1n }]);
  const rootStat = await statFusePath(withXml(multistatus(resource("https://example.test/dav/", true))), "/");
  assert.equal(rootStat.type, "directory");
});

test("UTF-16 XML is decoded with BOM", async () => {
  const data = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(multistatus(resource("/dav/", true)).replace("utf-8", "utf-16"), "utf16le")]);
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async () => new Response(data, { status: 207 }) });
  assert.equal((await statFusePath(fs, "/")).type, "directory");
});

test("missing required metadata is unsupported, denied property fails, malformed status is rejected", async () => {
  const wrap = (body: string) => multistatus(`<z:response><z:href>/dav/file</z:href>${body}</z:response>`);
  for (const [body, code] of [
    ['<z:propstat><z:prop><z:resourcetype/></z:prop><z:status>HTTP/1.1 200 OK</z:status></z:propstat>', "ENOTSUP"],
    ['<z:propstat><z:prop><z:resourcetype/></z:prop><z:status>HTTP/1.1 403 Forbidden</z:status></z:propstat>', "EACCES"],
    ['<z:status>403</z:status>', "EIO"],
  ]) {
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async url =>
      xmlResponse(new URL(url).pathname === "/dav/" ? multistatus(resource("/dav/", true)) : wrap(body!)) });
    await assert.rejects(fs.lookup(fs.root, new TextEncoder().encode("file")), { code });
  }
  await assert.rejects(statFusePath(withXml(multistatus()), "/"), { code: "EIO" });
  await assert.rejects(readFuseDirectory(withXml(multistatus(resource("/dav/", true), resource("/dav/", true)), { depth: "1",  }), "/"), { code: "EIO" });
  await assert.rejects(statFusePath(withXml(multistatus(resource("/dav/", true), resource("/dav/file"))), "/"), { code: "EACCES" });
});

for (const [status, code] of [[401, "EACCES"], [403, "EACCES"], [404, "ENOENT"], [423, "EBUSY"], [429, "EAGAIN"],
  [500, "EIO"], [501, "ENOTSUP"], [507, "ENOSPC"], [301, "ENOTSUP"], [302, "ENOTSUP"], [307, "ENOTSUP"], [308, "ENOTSUP"], [206, "EIO"]] as const) {
  test(`HTTP ${status} maps to ${code}, without retries or redirects`, async () => {
    let requests = 0;
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async () => {
      requests++;
      return new Response(null, { status, headers: { Location: "https://evil.test/" } });
    } });
    await assert.rejects(statFusePath(fs, "/"), { code });
    assert.equal(requests, 1);
  });
}

test("transport-followed redirects and mismatched final URL are rejected", async () => {
  for (const override of [{ redirected: true }, { url: "https://evil.test/dav/" }, { url: "https://example.test/dav/other" }, { type: "opaqueredirect" }]) {
    const response = xmlResponse(multistatus(resource("/dav/", true)));
    for (const [key, value] of Object.entries(override)) Object.defineProperty(response, key, { value });
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async () => response });
    await assert.rejects(statFusePath(fs, "/"), (error: unknown) => error instanceof FsError && ["ENOTSUP", "EACCES"].includes(error.code));
  }
});

test("partial DELETE failure is never swallowed by force", async () => {
  const mock = new MockDav();
  mock.files.set("/dir", null);
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => init.method === "DELETE"
    ? xmlResponse(multistatus('<z:response><z:href>/dav/dir/child</z:href><z:status>HTTP/1.1 404 Not Found</z:status></z:response>'))
    : mock.fetch(url, init) });
  await assert.rejects(removeFusePath(fs, "/dir", { recursive: true, force: true }), (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, "EIO");
    assert.ok(error.cause instanceof FsError);
    assert.equal(error.cause.code, "ENOENT");
    return true;
  });
});

test("standard depth-one listings are bounded, and pagination is never silently truncated", async () => {
  const xml = multistatus(resource("/dav/", true), ...Array.from({ length: 100 }, (_, index) => resource(`/dav/file${index}`)));
  assert.equal((await readFuseDirectory(withXml(xml, { depth: "1",  }), "/")).length, 100);
  await assert.rejects(readFuseDirectory(withXml(xml, { depth: "1", ...{ maxEntries: 10 } }), "/"), { code: "EFBIG" });
  await assert.rejects(readFuseDirectory(withXml(xml, { depth: "1", ...{ maxXmlBytes: 20 } }), "/"), { code: "EFBIG" });
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async () => xmlResponse(xml, { Link: '</dav/?page=2>; rel="next"' }) });
  await assert.rejects(readFuseDirectory(fs, "/"), { code: "ENOTSUP" });
  assert.deepEqual(await readFuseDirectory(withXml(multistatus(resource("/dav/", true)), { depth: "1",  }), "/"), []);
});

test("GET response bounds count actual streamed bytes and cancel on excess", async () => {
  const mock = new MockDav();
  mock.files.set("/file", new Uint8Array([1, 2, 3]));
  let cancelled = false;
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => init.method === "GET"
    ? new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); }, cancel() { cancelled = true; } }), { headers: { ETag: mock.etag("/file")! } })
    : mock.fetch(url, init) });
  await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 2 }), { code: "EFBIG" });
  assert.equal(cancelled, true);
  await assert.rejects(readFuseFile(fs, "/file", { maxBytes: -1 }), { code: "EINVAL" });
});

test("abort signals, body cancellation, timeouts and transport failures normalize errors", async () => {
  const { fs, mock } = fixture();
  const signal = AbortSignal.abort();
  await assert.rejects(statFusePath(fs, "/", { signal }), error => error === signal.reason);
  assert.equal(mock.requests.length, 0);
  const rejected = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async () => { throw new Error("offline"); } });
  await assert.rejects(statFusePath(rejected, "/"), { code: "EIO" });
  const timeout = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", timeoutMs: 20,
    fetch: async (_url, init) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true })) });
  const keepAlive = setTimeout(() => {}, 1000);
  try { await assert.rejects(statFusePath(timeout, "/"), { code: "ETIMEDOUT" }); }
  finally { clearTimeout(keepAlive); }
  const controller = new AbortController();
  let canceled = false;
  const waiting = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async () => {
    setTimeout(() => controller.abort(), 10);
    return new Response(new ReadableStream({ cancel() { canceled = true; } }), { status: 207 });
  } });
  await assert.rejects(statFusePath(waiting, "/", { signal: controller.signal }), error => error === controller.signal.reason);
  assert.equal(canceled, true);
});

test("real HTTP fetch exercises loopback PROPFIND/GET/PUT/MKCOL/MOVE/DELETE and native copy", async () => {
  const mock = new MockDav();
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const result = await mock.fetch(`http://${request.headers.host}${request.url}`, {
        method: request.method!, headers: request.headers as Record<string, string>,
        ...(body.length ? { body } : {}),
      });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      response.writeHead(500);
      response.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const fs = createWebDavFuseFileSystem({ baseUrl: `http://127.0.0.1:${address.port}/dav/`, fetch });
    await mkdirFusePath(fs, "/test");
    await writeFuseFile(fs, "/test/data &雪", new Uint8Array([0, 255, 128, 1]));
    await writeFuseFile(fs, "/test/empty", new Uint8Array(), { flag: "wx" });
    assert.deepEqual(await readFuseFile(fs, "/test/data &雪"), new Uint8Array([0, 255, 128, 1]));
    assert.deepEqual(await readFuseFile(fs, "/test/empty"), new Uint8Array());
    await createNodeFsBridge(fs).copyFile("/test/data &雪", "/copy");
    await renameFusePath(fs, "/copy", "/moved");
    await removeFusePath(fs, "/test", { recursive: true });
    await removeFusePath(fs, "/moved");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    assert.deepEqual(new Set(mock.requests.map((request) => request.init.method)), new Set(["PROPFIND", "MKCOL", "PUT", "GET", "MOVE", "DELETE"]));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("real fetch never contacts a redirect target", async () => {
  const requested: string[] = [];
  const server = createServer((request, response) => {
    requested.push(request.url!);
    response.writeHead(307, { Location: "/outside-root" });
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const fs = createWebDavFuseFileSystem({ baseUrl: `http://127.0.0.1:${address.port}/dav/`, fetch });
    await assert.rejects(statFusePath(fs, "/"), { code: "ENOTSUP" });
    assert.deepEqual(requested, ["/dav/"]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("bounded stress cycle preserves hundreds of binary and escaped resources", async () => {
  const { fs } = fixture();
  await mkdirFusePath(fs, "/stress/deep", { recursive: true });
  const names = Array.from({ length: 200 }, (_, index) => `file ${index} &雪%#?`);
  await Promise.all(names.map(async (name, index) => {
    const bytes = Uint8Array.from({ length: index % 37 }, (_, offset) => (index * 31 + offset) % 256);
    await writeFuseFile(fs, `/stress/deep/${name}`, bytes, { flag: "wx" });
    await createNodeFsBridge(fs).copyFile(`/stress/deep/${name}`, `/stress/${name}`, 1);
    await renameFusePath(fs, `/stress/${name}`, `/stress/moved-${name}`);
    assert.deepEqual(await readFuseFile(fs, `/stress/moved-${name}`), bytes);
  }));
  assert.equal((await readFuseDirectory(fs, "/stress/deep")).length, 200);
  assert.equal((await readFuseDirectory(fs, "/stress")).length, 201);
  await removeFusePath(fs, "/stress", { recursive: true });
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("exclusive native copy handles a destination created after preflight", async () => {
  const mock = new MockDav();
  mock.files.set("/file", new Uint8Array([1]));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    if (init.method === "PUT" && new URL(url).pathname === "/dav/new") mock.files.set("/new", new Uint8Array([2]));
    return mock.fetch(url, init);
  } });
  await assert.rejects(createNodeFsBridge(fs).copyFile("/file", "/new", 1), { code: "EEXIST" });
  assert.deepEqual(mock.files.get("/new"), new Uint8Array([2]));
});

test("recursive mkdir tolerates a concurrently created collection", async () => {
  const mock = new MockDav();
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    if (init.method === "MKCOL") mock.files.set("/race", null);
    return mock.fetch(url, init);
  } });
  await mkdirFusePath(fs, "/race", { recursive: true });
  assert.equal((await statFusePath(fs, "/race")).type, "directory");
});

test("malformed XML and DTD responses become filesystem EIO", async () => {
  for (const xml of ['<!DOCTYPE multistatus SYSTEM "http://evil.test/entity"><multistatus xmlns="DAV:"/>',
    '<z:multistatus xmlns:z="DAV:">', '<multistatus xmlns="urn:not-dav"/>']) {
    await assert.rejects(statFusePath(withXml(xml), "/"), { code: "EIO" });
  }
});
