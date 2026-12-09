import { statFusePath } from '@poe-code/safe-fs/core';
import { afterEach, expect, it, vi } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { escapeXml, multistatus, resource, xmlResponse } from "./migration/fs/webdav/mock.js";

afterEach(() => vi.restoreAllMocks());

function remote(text: string, maxTimestampPropertyBytes?: number) {
  const extra = '<z:propstat><z:prop><v:timestamps xmlns:v="urn:virtual-bash:metadata">'
    + escapeXml(text) + '</v:timestamps></z:prop><z:status>HTTP/1.1 200 OK</z:status></z:propstat>';
  const xml = multistatus(resource("/dav/", true, 0, extra, '"version"'));
  return createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/",
    maxXmlBytes: Buffer.byteLength(xml),
    ...(maxTimestampPropertyBytes === undefined ? {} : { maxTimestampPropertyBytes }),
    fetch: async () => xmlResponse(xml) });
}

const valid = { version: 1, etag: '"version"', type: "directory", atimeMs: -2000.5, mtimeMs: 3000 };

it.each([
  '{"junk":[' + '{},'.repeat(10_000) + '{}]}',
  JSON.stringify({ ...valid, junk: 1 }),
  JSON.stringify({ ...valid, atimeMs: [] }),
  JSON.stringify({ ...valid, atimeMs: { nested: {} } }),
  JSON.stringify(valid).slice(0, -1) + ',"version":1}',
  '[' + JSON.stringify(valid) + ']',
])("rejects untrusted metadata before parsing its full JSON graph (%#)", async text => {
  const parse = vi.spyOn(JSON, "parse");
  await expect(statFusePath(remote(text), "/")).rejects.toMatchObject({ code: "EIO" });
  expect(parse.mock.calls.some(([input]) => input === text)).toBe(false);
});

it("retains scalar timestamps and escaped strings", async () => {
  await expect(statFusePath(remote(JSON.stringify(valid)), "/")).resolves.toMatchObject({ atimeNs: -2000500000n, mtimeNs: 3000000000n });
});

it("ignores valid metadata for a stale entity tag", async () => {
  await expect(statFusePath(remote(JSON.stringify({ ...valid, etag: '"old"' })), "/")).resolves.toMatchObject({ atimeNs: 0n });
});

it("allows timestamp properties beyond the former byte ceiling by default", async () => {
  await expect(statFusePath(remote(" ".repeat(4097) + JSON.stringify(valid)), "/"))
    .resolves.toMatchObject({ atimeNs: -2000500000n, mtimeNs: 3000000000n });
});

it("enforces an explicit timestamp byte ceiling at the boundary", async () => {
  const text = JSON.stringify(valid);
  await expect(statFusePath(remote(text, Buffer.byteLength(text)), "/"))
    .resolves.toMatchObject({ mtimeNs: 3000000000n });
  await expect(statFusePath(remote(text, Buffer.byteLength(text) - 1), "/"))
    .rejects.toMatchObject({ code: "EIO" });
});
