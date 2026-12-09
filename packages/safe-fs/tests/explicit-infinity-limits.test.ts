import { mkdirFusePath, removeFusePath, setattrFusePath } from '../src/fs/fuse-path-mutations.js';
import { readFuseFile, writeFuseFile, readFuseDirectory, readFuseFileStream, statFusePath } from '../src/fs/fuse-runtime.js';
import { expect, test } from "vitest";
import { collectBytes } from "../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createS3NamespaceFileSystem } from "../src/fs/s3/namespace.js";
import { parseXml } from "../src/fs/webdav/xml.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

const bytes = Uint8Array.of(1, 2, 3);

test("S3 accepts explicit unlimited read, stream, listing, request and removal limits", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"], pageSize: 1 });
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", maxReadBytes: Infinity,
    maxStreamBytes: Infinity, maxListEntries: Infinity, maxRequests: Infinity,
    removalLimits: { maxRequests: Infinity, maxListEntries: Infinity, maxDeleteObjects: Infinity } });
  await mkdirFusePath(fs, "/dir");
  for (let i = 0; i < 40; i++) await writeFuseFile(fs, `/dir/${i}`, bytes);
  expect(await readFuseFile(fs, "/dir/0", { maxBytes: Infinity })).toEqual(bytes);
  expect(await collectBytes(readFuseFileStream(fs, "/dir/0"), {})).toEqual(bytes);
  expect(await readFuseDirectory(fs, "/dir")).toHaveLength(40);
  await removeFusePath(fs, "/dir", { recursive: true });
  await expect(statFusePath(fs, "/dir")).rejects.toMatchObject({ code: "ENOENT" });
});

test("overlay accepts unlimited buffering and per-read bytes", async () => {
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/f", bytes);
  const fs = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower, maxBufferBytes: Infinity });
  expect(await readFuseFile(fs, "/f", { maxBytes: Infinity })).toEqual(bytes);
  await writeFuseFile(fs, "/f", bytes, { flag: "a" });
  expect(await readFuseFile(fs, "/f", { maxBytes: Infinity })).toEqual(Uint8Array.of(...bytes, ...bytes));
});

test("WebDAV accepts unlimited response, XML, listing and per-read bytes", async () => {
  const mock = new MockDav();
  mock.files.set("/f", bytes);
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: mock.fetch,
    maxEntries: Infinity, maxResponseBytes: Infinity, maxXmlBytes: Infinity });
  expect(await readFuseDirectory(fs, "/")).toHaveLength(1);
  expect(await readFuseFile(fs, "/f", { maxBytes: Infinity })).toEqual(bytes);
});

test("quota accepts unlimited storage, scan entries and scan depth", async () => {
  const fs = createQuotaFuseFileSystem((createMemoryFuseFileSystem()), {
    maxBytes: Infinity, maxScanEntries: Infinity, maxScanDepth: Infinity,
  });
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/f", bytes);
  await writeFuseFile(fs, "/dir/f", bytes, { flag: "a" });
  expect(await readFuseFile(fs, "/dir/f")).toEqual(Uint8Array.of(...bytes, ...bytes));
});

test("collectBytes accepts explicit unlimited memory", async () => {
  const source = (async function* () { yield bytes; yield bytes; })();
  expect(await collectBytes(source, { maxBytes: Infinity, maxMemoryBytes: Infinity }))
    .toEqual(Uint8Array.of(...bytes, ...bytes));
});

test.each([NaN, -Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])("resource limits still reject invalid value %s", async value => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/f", bytes);
  await expect(readFuseFile(memory, "/f", { maxBytes: value })).rejects.toMatchObject({ code: "EINVAL" });
  await expect(readFuseFile(createDeviceFuseFileSystem(memory), "/dev/null", { maxBytes: value })).rejects.toMatchObject({ code: "EINVAL" });
  expect(() => createOverlayFuseFileSystem({ upper: memory, lower: memory, maxBufferBytes: value })).toThrow();
  expect(() => createQuotaFuseFileSystem((memory), { maxBytes: value })).toThrow();
  for (const key of ["maxScanEntries", "maxScanDepth"]) {
    expect(() => createQuotaFuseFileSystem((memory), { maxBytes: Infinity, [key]: value })).toThrow();
  }
  const transport = new MockS3Client({ buckets: ["bucket"] });
  for (const key of ["maxReadBytes", "maxStreamBytes", "maxListEntries", "maxRequests"]) {
    expect(() => createS3FuseFileSystem({ transport, bucket: "bucket", [key]: value })).toThrow();
  }
  for (const key of ["maxResponseBytes", "maxXmlBytes", "maxEntries"]) {
    expect(() => createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/", fetch: new MockDav().fetch, [key]: value })).toThrow();
  }
  await expect(collectBytes((async function* () { yield bytes; })(), { maxMemoryBytes: value })).rejects.toThrow(RangeError);
});

test("Infinity does not become a valid mode, page size, offset, chunk size or truncate length", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  expect(() => createS3FuseFileSystem({ transport, bucket: "bucket", pageSize: Infinity })).toThrow();
  const s3 = createS3FuseFileSystem({ transport, bucket: "bucket" });
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createMemoryFuseFileSystem() });
  const dav = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: new MockDav().fetch });
  await expect(writeFuseFile(s3, "/f", bytes, { mode: Infinity })).rejects.toMatchObject({ code: "EINVAL" });
  for (const fs of [s3, overlay, dav]) {
    await writeFuseFile(fs, "/f", bytes);
    await expect(setattrFusePath(fs, "/f", { size: Infinity as unknown as bigint })).rejects.toThrow();
    for (const options of [{ start: Infinity }, { chunkSize: Infinity }]) {
      await expect(collectBytes(readFuseFileStream(fs, "/f", options), {})).rejects.toThrow();
    }
  }
});

for (const adapter of ["memory", "overlay", "mount", "device", "readonly", "quota", "s3", "webdav", "namespace"] as const) {
  test(`${adapter} accepts unlimited per-operation reads and directory listings`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/f", bytes);
    const dav = new MockDav();
    dav.files.set("/f", bytes);
    const transport = new MockS3Client({ buckets: ["bucket"] });
    const fs = adapter === "memory" ? memory
      : adapter === "overlay" ? createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: memory })
      : adapter === "mount" ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }])
      : adapter === "device" ? createDeviceFuseFileSystem(memory)
      : adapter === "readonly" ? createReadOnlyFuseFileSystem(memory)
      : adapter === "quota" ? createQuotaFuseFileSystem((memory), { maxBytes: Infinity })
      : adapter === "s3" ? createS3FuseFileSystem({ transport, bucket: "bucket" })
      : adapter === "webdav" ? createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: dav.fetch })
      : await createS3NamespaceFileSystem({ client: transport, bucket: "bucket", key: "manifest",
        maxBytes: Infinity, maxEntries: Infinity, maxManifestBytes: Infinity, maxAttempts: Infinity,
        maxStagedBytes: Infinity, maxStagedPages: Infinity, maxFileBytes: Infinity, maxOpenFiles: Infinity });
    if (adapter === "s3" || adapter === "namespace") await writeFuseFile(fs, "/f", bytes);
    expect(await collectBytes(readFuseFileStream(fs, "/f", { maxBytes: Infinity }), {})).toEqual(bytes);
    expect(await readFuseDirectory(fs, "/", { maxEntries: Infinity })).toEqual(await readFuseDirectory(fs, "/"));
    await expect(readFuseFile(fs, "/f", { maxBytes: 2 })).rejects.toMatchObject({ code: "EFBIG" });
    await expect(readFuseDirectory(fs, "/", { maxEntries: 0 })).rejects.toMatchObject({ code: "EFBIG" });
  });
}

test("null device accepts unlimited reads without allowing infinite stream sizes", async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  expect(await readFuseFile(fs, "/dev/null", { maxBytes: Infinity })).toEqual(new Uint8Array());
  expect(await readFuseFile(fs, "/dev/null", { maxBytes: 0 })).toEqual(new Uint8Array());
  await expect(collectBytes(readFuseFileStream(fs, "/dev/null", { chunkSize: Infinity }), {})).rejects.toMatchObject({ code: "EINVAL" });
});

test("WebDAV XML accepts unlimited response counts and still enforces finite limits", () => {
  const xml = '<multistatus xmlns="DAV:"><response/><response/></multistatus>';
  expect(parseXml(xml, { maxResponses: Infinity }).children).toHaveLength(2);
  expect(() => parseXml(xml, { maxResponses: 1 })).toThrow("response limit exceeded");
  for (const maxResponses of [NaN, -Infinity, -1, 0, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => parseXml(xml, { maxResponses })).toThrow(RangeError);
  }
});
