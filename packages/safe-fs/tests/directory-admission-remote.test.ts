import assert from "node:assert/strict";
import { expect, onTestFinished, test, vi } from "vitest";
import { readFuseDirectory } from "../src/fs/fuse-runtime.js";
import type { ReadDirectoryOptions } from "../src/contracts/filesystem.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createS3Transport, type S3ListOutput } from "../src/fs/s3/transport.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { multistatus, resource, xmlResponse } from "./migration/fs/webdav/mock.js";

const bounded = (maxEntries: number, signal?: AbortSignal): ReadDirectoryOptions => ({ maxEntries, ...(signal ? { signal } : {}) });
function s3(pages: S3ListOutput[]) {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  let index = 0;
  const list = vi.spyOn(transport, "listObjectsV2").mockImplementation(async input => {
    if (input.Prefix !== "scope/") return { Contents: [], IsTruncated: false };
    assert.ok(index < pages.length, "unexpected listing request after admission failed");
    return { IsTruncated: false, ...pages[index++]! };
  });
  const fs = createS3FuseFileSystem({ transport: createS3Transport(transport), bucket: "bucket", prefix: "scope" });
  onTestFinished(() => fs.destroy());
  return { fs, list };
}
const object = (name: string) => ({ Key: `scope/${name}`, Size: 0 });

test("S3 stops fetching backend pages after consumer entry overflow", async () => {
  const { fs, list } = s3([
    { Contents: [object("a")], IsTruncated: true, NextContinuationToken: "next" },
    { Contents: [object("b")], IsTruncated: true, NextContinuationToken: "never" },
    { Contents: [object("c")] },
  ]);
  await assert.rejects(readFuseDirectory(fs, "/", bounded(1)), { code: "EFBIG" });
  assert.equal(list.mock.calls.filter(([input]) => input.Prefix === "scope/").length, 2);
  assert.ok(list.mock.calls.every(([input]) => input.MaxKeys === (input.Prefix === "scope/" ? 1000 : 1)));
});

test("S3 excludes its directory marker and counts distinct children across pages", async () => {
  const { fs, list } = s3([
    { Contents: [object(""), object("a")], IsTruncated: true, NextContinuationToken: "next" },
    { Contents: [object("a")], CommonPrefixes: [{ Prefix: "scope/b/" }] },
  ]);
  assert.deepEqual((await readFuseDirectory(fs, "/", bounded(2))).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: "a", type: "file" }, { name: "b", type: "directory" }]);
  assert.ok(list.mock.calls.every(([input]) => input.MaxKeys === (input.Prefix === "scope/" ? 1000 : 1)));
  const empty = s3([{ Contents: [object("")] }]);
  assert.deepEqual(await readFuseDirectory(empty.fs, "/", bounded(0)), []);
  assert.equal(empty.list.mock.calls[0]?.[0].MaxKeys, 1000);
});

test("S3 preserves bounded default paging, service order, collisions and continuation-token validation", async () => {
  const legacy = s3([{ Contents: [object("b"), object("a")] }]);
  assert.deepEqual((await readFuseDirectory(legacy.fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["b", "a"]);
  assert.equal(legacy.list.mock.calls.find(([input]) => input.Delimiter === "/")?.[0].MaxKeys, 1000);
  const collision = s3([{ Contents: [object("a")], CommonPrefixes: [{ Prefix: "scope/a/" }] }]);
  await assert.rejects(readFuseDirectory(collision.fs, "/", bounded(1)), { code: "ENOTSUP" });
  const repeated = s3([
    { Contents: [object("a")], IsTruncated: true, NextContinuationToken: "repeat" },
    { Contents: [object("a")], IsTruncated: true, NextContinuationToken: "repeat" },
  ]);
  await assert.rejects(readFuseDirectory(repeated.fs, "/", bounded(1)), { code: "EIO" });
  assert.equal(repeated.list.mock.calls.filter(([input]) => input.Prefix === "scope/").length, 2);
});

test("S3 failed page validation does not discard children on retry", async () => {
  const page = { Contents: [object("b"), object("c")], IsTruncated: false };
  const { fs, list } = s3([
    { Contents: [object("a")], IsTruncated: true, NextContinuationToken: "next" }, page, page,
  ]);
  const listing = list.getMockImplementation()!;
  let fail = true;
  list.mockImplementation(async input => {
    if (input.Prefix === "scope/c/" && fail) { fail = false; throw new Error("collision probe failed"); }
    return listing(input);
  });
  const dh = await fs.opendir(fs.root);
  try {
    const first = await fs.readdir(fs.root, dh, 0n, 2), offset = first.entries[0]!.nextOffset;
    await expect(fs.readdir(fs.root, dh, offset, 2)).rejects.toMatchObject({ code: "EIO" });
    const retry = await fs.readdir(fs.root, dh, offset, 2);
    expect(retry.entries.map(entry => new TextDecoder().decode(entry.name))).toEqual(["b", "c"]);
    expect(retry.eof).toBe(true);
  } finally { await fs.releasedir(fs.root, dh); }
});

test("S3 rewinding a directory resets duplicate admission", async () => {
  const pages = [{ Contents: [object("a")], IsTruncated: true, NextContinuationToken: "next" }, { Contents: [object("b")] }];
  const { fs } = s3([...pages, ...pages]);
  const dh = await fs.opendir(fs.root);
  try {
    for (let pass = 0; pass < 2; pass++) {
      const first = await fs.readdir(fs.root, dh, 0n, 1);
      const second = await fs.readdir(fs.root, dh, first.entries[0]!.nextOffset, 1);
      expect([...first.entries, ...second.entries].map(entry => new TextDecoder().decode(entry.name))).toEqual(["a", "b"]);
      expect(second.eof).toBe(true);
    }
  } finally { await fs.releasedir(fs.root, dh); }
});

test("WebDAV rejects the next child before constructing or validating its stat", async () => {
  const xml = multistatus(resource("/dav/", true), resource("/dav/a"), resource("/dav/b", false, NaN));
  const fetch = vi.fn(async (_url: string, init: RequestInit) => xmlResponse(new Headers(init.headers).get("Depth") === "0" ? multistatus(resource("/dav/", true)) : xml));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch, maxEntries: 2 });
  await assert.rejects(readFuseDirectory(fs, "/", bounded(1)), { code: "EFBIG" });
  // Root getattr and directory access admission precede the single listing request.
  assert.deepEqual(fetch.mock.calls.map(([url, init]) => ({
    url, method: init.method, depth: new Headers(init.headers).get("Depth"),
  })), [
    { url: "https://example.invalid/dav/", method: "PROPFIND", depth: "0" },
    { url: "https://example.invalid/dav/", method: "PROPFIND", depth: "0" },
    { url: "https://example.invalid/dav/", method: "PROPFIND", depth: "1" },
  ]);
});

test("WebDAV excludes the requested resource even when listed last", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => xmlResponse(new Headers(init.headers).get("Depth") === "0"
    ? multistatus(resource("/dav/", true)) : multistatus(resource("/dav/b"), resource("/dav/a"), resource("/dav/", true))));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch });
  assert.deepEqual((await readFuseDirectory(fs, "/", bounded(2))).map(entry => new TextDecoder().decode(entry.name)), ["a", "b"]);
  await assert.rejects(readFuseDirectory(fs, "/", bounded(1)), { code: "EFBIG" });
  const empty = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: async () => xmlResponse(multistatus(resource("/dav/", true))) });
  assert.deepEqual(await readFuseDirectory(empty, "/", bounded(0)), []);
});

test("WebDAV preserves duplicate and out-of-depth response errors", async () => {
  for (const [children, code] of [
    [[resource("/dav/a"), resource("/dav/a")], "EIO"],
    [[resource("/dav/a/b")], "EACCES"],
  ] as const) {
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: async (_url, init) => xmlResponse(
      new Headers(init.headers).get("Depth") === "0" ? multistatus(resource("/dav/", true)) : multistatus(resource("/dav/", true), ...children)) });
    await assert.rejects(readFuseDirectory(fs, "/", bounded(1)), { code });
  }
});

for (const adapter of ["S3", "WebDAV"] as const) test(`${adapter} validates limits before transport while preserving caller cancellation`, async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  const list = vi.spyOn(transport, "listObjectsV2");
  const fetch = vi.fn(async () => xmlResponse(multistatus(resource("/dav/", true))));
  const fs = adapter === "S3" ? createS3FuseFileSystem({ transport, bucket: "bucket" }) : createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch });
  for (const value of [-1, 0.5, -Infinity, NaN]) await assert.rejects(readFuseDirectory(fs, "/", bounded(value)), { code: "EINVAL" });
  const caller = new AbortController(); caller.abort(false);
  await expect(readFuseDirectory(fs, "/", bounded(-1, caller.signal))).rejects.toBe(false);
  assert.equal(list.mock.calls.length, 0); assert.equal(fetch.mock.calls.length, 0);
});

for (const adapter of ["S3", "WebDAV"] as const) test(`${adapter} keeps response-time cancellation primary over entry overflow`, async () => {
  const caller = new AbortController();
  const transport = new MockS3Client({ buckets: ["bucket"] });
  transport.listObjectsV2 = async input => {
    if (input.Delimiter === undefined) return { Contents: [], IsTruncated: false };
    caller.abort(null);
    return { Contents: [{ Key: "a", Size: 0 }] };
  };
  const fs = adapter === "S3" ? createS3FuseFileSystem({ transport, bucket: "bucket" }) : createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: async () => {
    caller.abort(null);
    return xmlResponse(multistatus(resource("/dav/", true), resource("/dav/a")));
  } });
  await expect(readFuseDirectory(fs, "/", bounded(0, caller.signal))).rejects.toBe(null);
});
