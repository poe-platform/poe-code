import { describe, expect, it } from "vitest";
import type { ErrnoCode } from "../src/contracts/errors.js";
import { registerOwnedResourceResponse, resourceIdentifier } from "../src/fs/webdav/resource-id.js";
import { withLoopbackDav } from "./migration/fs/webdav/property-fixture.js";
import { compareFuseInodes } from "../src/fs/fuse-identity.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav, multistatus, xmlResponse, escapeXml } from "./migration/fs/webdav/mock.js";

const encode = (value: string) => new TextEncoder().encode(value);
const baseUrl = "https://example.test/dav/";

function server() {
  const mock = new MockDav();
  mock.files.set("/source", encode("same content"));
  mock.files.set("/target", encode("same content"));
  return mock;
}

describe("WebDAV native resource identity", () => {
  it("compares full protocol IDs across independent transport instances using metadata only", async () => {
    const mock = server();
    const left = createWebDavFuseFileSystem({ baseUrl, fetch: mock.createFetch() });
    const right = createWebDavFuseFileSystem({ baseUrl: "https://alias.test/dav/", fetch: mock.createFetch() });
    const source = await left.lookup(left.root, encode("source"));
    const alias = await right.lookup(right.root, encode("source"));
    const target = await right.lookup(right.root, encode("target"));
    expect(await compareFuseInodes(left, source.ino, right, alias.ino, {})).toBe(true);
    expect(await compareFuseInodes(left, source.ino, right, target.ino, {})).toBe(false);
    expect(mock.requests.every(request => request.init.method === "PROPFIND")).toBe(true);
    await left.destroy(); await right.destroy();
  });

  it("recognizes case-binding aliases within one native provider", async () => {
    const mock = server();
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
      const requested = new URL(url), alias = requested.pathname === "/dav/SOURCE";
      if (alias) requested.pathname = "/dav/source";
      const response = await mock.fetch(requested.href, init);
      if (!alias || init.method !== "PROPFIND") return response;
      return new Response((await response.text()).replaceAll("/dav/source", "/dav/SOURCE"), { status: response.status, headers: response.headers });
    } });
    const source = await fs.lookup(fs.root, encode("source"));
    const alias = await fs.lookup(fs.root, encode("SOURCE"));
    expect(await fs.sameInode!(source.ino, alias.ino)).toBe(true);
    await fs.destroy();
  });

  it("leaves distinct references unknown when the server omits resource IDs", async () => {
    const mock = server();
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
      if (String(init.body).includes("resource-id")) return xmlResponse(multistatus(`<d:response><d:href>${new URL(url).pathname}</d:href><d:propstat><d:prop><d:resource-id/></d:prop><d:status>HTTP/1.1 404 Missing</d:status></d:propstat></d:response>`.replaceAll("d:", "z:")));
      return mock.fetch(url, init);
    } });
    const source = await fs.lookup(fs.root, encode("source"));
    const target = await fs.lookup(fs.root, encode("target"));
    expect(await fs.sameInode!(source.ino, target.ino)).toBeUndefined();
    await fs.destroy();
  });

  it("does not query a replacement after an observed version changed", async () => {
    const mock = server();
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch });
    const source = await fs.lookup(fs.root, encode("source"));
    const target = await fs.lookup(fs.root, encode("target"));
    mock.files.set("/source", encode("changed"));
    await expect(fs.sameInode!(source.ino, target.ino)).rejects.toMatchObject({ code: "EAGAIN" });
    expect(mock.requests.every(request => request.init.method === "PROPFIND")).toBe(true);
    await fs.destroy();
  });
});

const identifier = "urn:uuid:2f816de0-c84b-43c8-8650-d3e92bfe6d8d";
const bodyText = (init: RequestInit) => init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init.body);
const identityRequest = (init: RequestInit) => init.method === "PROPFIND" && bodyText(init).includes("resource-id");
const propstat = (value: string, status = 200) => `<z:propstat><z:prop>${value}</z:prop><z:status>HTTP/1.1 ${status} Status</z:status></z:propstat>`;
const property = (value = identifier) => `<z:resource-id><z:href>${escapeXml(value)}</z:href></z:resource-id>`;
const response = (value: string, href = "/dav/source") => `<z:response><z:href>${href}</z:href>${value}</z:response>`;

const malformed: readonly [string, string, ErrnoCode | "unknown"][] = [
  ["absent property", response(propstat("<z:getetag/>")), "unknown"],
  ["property404", response(propstat("<z:resource-id/>", 404)), "unknown"],
  ["wrong property namespace", response(propstat('<v:resource-id xmlns:v="urn:other"><z:href>urn:uuid:other</z:href></v:resource-id>')), "unknown"],
  ["duplicate property", response(propstat(property() + property())), "EIO"],
  ["conflicting statuses", response(propstat(property()) + propstat("<z:resource-id/>", 404)), "EIO"],
  ["missing property href", response(propstat("<z:resource-id/>")), "EIO"],
  ["duplicate property href", response(propstat(`<z:resource-id><z:href>${identifier}</z:href><z:href>${identifier}</z:href></z:resource-id>`)), "EIO"],
  ["nested property href", response(propstat("<z:resource-id><z:href><z:href/></z:href></z:resource-id>")), "EIO"],
  ["mixed property text", response(propstat(`<z:resource-id>bad<z:href>${identifier}</z:href></z:resource-id>`)), "EIO"],
  ["relative identifier", response(propstat(property("relative/resource"))), "EIO"],
  ["bad percent escape", response(propstat(property("urn:example:bad%GG"))), "EIO"],
  ["invalid UUID", response(propstat(property("urn:uuid:bad"))), "EIO"],
  ["wrong requested href", response(propstat(property()), "/dav/target"), "EACCES"],
  ["escaped root", response(propstat(property()), "/other/source"), "EACCES"],
  ["case-changed requested href", response(propstat(property()), "/dav/SOURCE"), "EACCES"],
  ["extra response", response(propstat(property())) + response(propstat(property()), "/dav/target"), "EIO"],
  ["whole resource404", response("<z:status>HTTP/1.1 404 Missing</z:status>"), "ENOENT"],
  ["denied property", response(propstat(property(), 403)), "EACCES"],
  ["locked property", response(propstat(property(), 423)), "EBUSY"],
  ["invalid success status", response(propstat(property(), 201)), "EIO"],
];


for (const [name, xml, code] of malformed) {
  it(`native resource ID ${name} preserves admission`, async () => {
    const mock = server();
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch: (url, init) => identityRequest(init)
      ? Promise.resolve(xmlResponse(multistatus(xml))) : mock.fetch(url, init) });
    const source = await fs.lookup(fs.root, encode("source"));
    const target = await fs.lookup(fs.root, encode("target"));
    if (code === "unknown") {
      const left = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch });
      const peer = await left.lookup(left.root, encode("source"));
      expect(await compareFuseInodes(fs, source.ino, left, peer.ino, {})).toBeUndefined();
      await left.destroy();
    } else await expect(fs.sameInode!(source.ino, target.ino)).rejects.toMatchObject({ code });
    expect(mock.requests.every(request => request.init.method === "PROPFIND")).toBe(true);
    expect(mock.files.get("/source")).toEqual(encode("same content"));
    await fs.destroy();
  });
}

it("native identity negotiates over actual HTTP without private response provenance", async () => {
  const mock = server();
  await withLoopbackDav(mock.fetch, async (baseUrl, fetch) => {
    const left = createWebDavFuseFileSystem({ baseUrl, fetch });
    const right = createWebDavFuseFileSystem({ baseUrl, fetch });
    const source = await left.lookup(left.root, encode("source"));
    const alias = await right.lookup(right.root, encode("source"));
    const target = await right.lookup(right.root, encode("target"));
    expect(await compareFuseInodes(left, source.ino, right, alias.ino, {})).toBe(true);
    expect(await compareFuseInodes(left, source.ino, right, target.ino, {})).toBe(false);
    await left.destroy(); await right.destroy();
  });
});

it("native comparisons preserve cancellation before the peer query", async () => {
  const mock = server(), caller = new AbortController();
  const reason = { caller: true };
  let queries = 0;
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    const result = await mock.fetch(url, init);
    if (identityRequest(init)) { queries++; caller.abort(reason); }
    return result;
  } });
  const source = await fs.lookup(fs.root, encode("source"));
  const target = await fs.lookup(fs.root, encode("target"));
  await expect(fs.sameInode!(source.ino, target.ino, { signal: caller.signal })).rejects.toBe(reason);
  expect(queries).toBe(1);
  await expect(fs.sameInode!(source.ino, target.ino, { signal: caller.signal })).rejects.toBe(reason);
  expect(queries).toBe(1);
  await fs.destroy();
});

it("native identity rejects protocol answers contradicting private response provenance", async () => {
  const mock = server();
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    if (!identityRequest(init)) return mock.fetch(url, init);
    const result = xmlResponse(multistatus(response(propstat(property()))));
    registerOwnedResourceResponse(result, new Map([["/source", { storage: {}, resource: {}, identifier: "urn:example:different" }]]));
    return result;
  } });
  const source = await fs.lookup(fs.root, encode("source"));
  const target = await fs.lookup(fs.root, encode("target"));
  await expect(fs.sameInode!(source.ino, target.ino)).rejects.toMatchObject({ code: "EIO" });
  await fs.destroy();
});

it("native resource identity observes rebinding with the same content validator", async () => {
  const mock = server();
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    const result = await mock.fetch(url, init);
    if (!identityRequest(init) || !aliased) return result;
    return xmlResponse(multistatus(response(propstat(property()), new URL(url).pathname)));
  } });
  let aliased = false;
  const source = await fs.lookup(fs.root, encode("source"));
  const target = await fs.lookup(fs.root, encode("target"));
  expect(await fs.sameInode!(source.ino, target.ino)).toBe(false);
  aliased = true;
  expect(await fs.sameInode!(source.ino, target.ino)).toBe(true);
  await fs.destroy();
});

it("resource URI normalization preserves case-sensitive identifiers", () => {
  expect(resourceIdentifier(identifier.toUpperCase())).toBe(identifier);
  expect(resourceIdentifier("https://identity.example/Resource/A")).toBe("https://identity.example/Resource/A");
  expect(resourceIdentifier("urn:example:Entry-A")).not.toBe(resourceIdentifier("urn:example:entry-a"));
});

it("unpublished creates are distinct until publication requires remote identity", async () => {
  const mock = server();
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    if (identityRequest(init)) return xmlResponse(multistatus(response(propstat('<z:resource-id/>', 404), new URL(url).pathname)));
    return mock.fetch(url, init);
  } });
  try {
    const source = await fs.lookup(fs.root, encode("source"));
    const first = await fs.create!(fs.root, encode("new"), { flag: "wx", access: "write", writeOperation: "write" });
    const second = await fs.create!(fs.root, encode("other"), { flag: "wx", access: "write", writeOperation: "write" });
    expect(await fs.sameInode!(first.ino, first.ino)).toBe(true);
    expect(await fs.sameInode!(first.ino, second.ino)).toBe(false);
    expect(await fs.sameInode!(first.ino, source.ino)).toBe(false);
    expect(await fs.sameInode!(source.ino, first.ino)).toBe(false);
    await fs.write!(first.ino, first.fh, 0n, encode("new"));
    await fs.flush!(first.ino, first.fh);
    expect(await fs.sameInode!(first.ino, source.ino)).toBeUndefined();
    expect(await fs.sameInode!(first.ino, second.ino)).toBe(false);
    await fs.release(first.ino, first.fh);
    await fs.release(second.ino, second.fh, { discard: true });
    for (const entry of [source, first, second]) await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); }
});
