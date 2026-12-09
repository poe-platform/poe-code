import { readFuseFile, readFuseFileStream, writeFuseFile, statFusePath, openFuseFile } from '../src/fs/fuse-runtime.js';
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { PythonFileSystem } from "../src/python/filesystem.js";
import { parseXml } from "../src/xml.js";
import { objectPublicationFixture } from "./helpers/object-publication.js";
import { createS3NamespaceFileSystem } from "../src/fs/s3/namespace.js";
import { MockS3Client } from "../src/fs/s3/mock.js";

it.each([{}, { maxMetadataUnits: 10 }, { maxRetainedBytes: 64 * 1024 * 1024 }])("omitted memory file quotas stay unlimited with %j", async options => {
  const fs = createMemoryFuseFileSystem(options);
  const bytes = new Uint8Array(16 * 1024 * 1024 + 1);
  await writeFuseFile(fs, "/large", bytes);
  expect((await statFusePath(fs, "/large")).size).toBe(BigInt(bytes.length));
});

it("omitted XML quotas stay unlimited when another limit is supplied", () => {
  const xml = "<r>".repeat(65) + "</r>".repeat(65);
  expect(parseXml(xml, { maxNodes: 100 }).localName).toBe("r");
  expect(() => parseXml(xml, { maxDepth: 64 })).toThrow("resource limit");
  const attributes = Array.from({ length: 129 }, (_, i) => ` a${i}="x"`).join("");
  expect(parseXml(`<r${attributes}/>`, { maxNodes: 1 }).attributes).toHaveLength(129);
});

it("omitted Python handle quotas stay unlimited while explicit ones are honored", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f", new Uint8Array());
  const bridge = new PythonFileSystem(fs, { cwd: "/", maxDirectoryEntries: 1 });
  const limited = new PythonFileSystem(fs, { cwd: "/", maxOpenFiles: 1 });
  try {
    for (let i = 0; i < 257; i++) await bridge.dispatch({ op: "open", args: ["/f", 0] });
    await limited.dispatch({ op: "open", args: ["/f", 0] });
    await expect(limited.dispatch({ op: "open", args: ["/f", 0] })).rejects.toMatchObject({ code: "EMFILE" });
  } finally { await bridge.close(); await limited.close(); }
});

it("native owned cleanup leases have no implicit operation quota", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (let i = 0; i < 257; i++) {
    const file = await openFuseFile(fs, `/file${i}`, { flag: "wx", ownCleanup: true });
    await file.release();
    await file.cleanup!.remove();
    await file.cleanup!.close();
  }
  await expect(statFusePath(fs, "/file256")).rejects.toMatchObject({ code: "ENOENT" });
});

it("overlay has no default copy-up byte quota", async () => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  const limited = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower, maxBufferBytes: 1 });
  onTestFinished(async () => { await fs.destroy(); await limited.destroy(); await upper.destroy(); await lower.destroy(); });
  const bytes = new Uint8Array(16 * 1024 * 1024 + 1);
  await writeFuseFile(lower, "/f", bytes);
  const handle = await openFuseFile(fs, "/f", { flag: "r", access: "write" });
  await handle.release();
  expect((await statFusePath(upper, "/f")).size).toBe(BigInt(bytes.length));
  await expect(openFuseFile(limited, "/f", { flag: "r", access: "write" })).rejects.toMatchObject({ code: "EFBIG" });
});

it.each([{}, { maxFileBytes: 8 }])("object descriptors omit unrelated handle quotas with %j", async options => {
  const { fs } = await objectPublicationFixture(false, 4, undefined, options);
  const handles = [];
  try {
    for (let i = 0; i < 65; i++) handles.push(await openFuseFile(fs, "/file", { flag: "r" }));
  } finally { await Promise.all(handles.map(handle => handle.release())); }
});

it("S3 resource quotas are unlimited and explicit settings can exceed the former ceilings", async () => {
  const { createS3FuseFileSystem, MockS3Client } = await import("../src/fs/s3/index.js");
  const transport = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", maxListEntries: 1 });
  expect(() => createS3FuseFileSystem({ transport, bucket: "bucket", maxStreamBytes: 5_000_000_001 })).not.toThrow();
  await writeFuseFile(fs, "/f", Uint8Array.of(1, 2));
  expect(await readFuseFile(fs, "/f")).toEqual(Uint8Array.of(1, 2));
  await expect(readFuseFile(fs, "/f", { maxBytes: 1 })).rejects.toMatchObject({ code: "EFBIG" });
});

it("WebDAV resource defaults are unlimited while deadlines remain opt-in", async () => {
  const { createWebDavFuseFileSystem } = await import("../src/fs/webdav/webdav.js");
  const { MockDav } = await import("./migration/fs/webdav/mock.js");
  const mock = new MockDav();
  mock.files.set("/f", Uint8Array.of(1, 2));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: mock.fetch, maxEntries: 1 });
  expect(await readFuseFile(fs, "/f")).toEqual(Uint8Array.of(1, 2));
  await expect(readFuseFile(fs, "/f", { maxBytes: 1 })).rejects.toMatchObject({ code: "EFBIG" });
});

it("S3 HTTP accepts explicit quotas above former implicit ceilings", async () => {
  const { createS3HttpTransport } = await import("../src/fs/s3/http/transport.js");
  expect(() => createS3HttpTransport({ endpoint: "https://example.invalid", region: "us-east-1",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
    maxGetBytes: 2 * 1024 * 1024 * 1024, maxPutBytes: 2 * 1024 * 1024 * 1024, maxXmlBytes: 17 * 1024 * 1024,
  })).not.toThrow();
});

it("Python directory listings do not forward an omitted quota to the backend", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  await writeFuseFile(fs, "/b", new Uint8Array());
  const bridge = new PythonFileSystem(fs, { cwd: "/", maxOpenFiles: 1 });
  const limited = new PythonFileSystem(fs, { cwd: "/", maxDirectoryEntries: 1 });
  try {
    expect(await bridge.dispatch({ op: "readdir", args: ["/"] })).toHaveLength(2);
    await expect(limited.dispatch({ op: "readdir", args: ["/"] })).rejects.toMatchObject({ code: "EFBIG" });
  } finally { await bridge.close(); await limited.close(); }
});

it("S3 namespace entry limits do not impose a file byte quota", async () => {
  const client = new MockS3Client({ buckets: ["owned"] });
  const fs = await createS3NamespaceFileSystem({ client, bucket: "owned", key: "namespace.json",
    maxManifestBytes: 8 * 1024 * 1024, maxEntries: 10 });
  const bytes = new Uint8Array(1024 * 1024 + 1);
  await writeFuseFile(fs, "/f", bytes);
  expect((await statFusePath(fs, "/f")).size).toBe(BigInt(bytes.length));
});

it("S3 namespace accepts large explicit limits and keeps omitted handle quotas unlimited", async () => {
  const client = new MockS3Client({ buckets: ["owned"] });
  const options = { client, bucket: "owned", key: "namespace.json" };
  const fs = await createS3NamespaceFileSystem({ ...options, maxBytes: 67108865, maxEntries: 65537,
    maxManifestBytes: 268435457 });
  const limited = await createS3NamespaceFileSystem({ ...options, key: "limited.json", maxBytes: 1 });
  await expect(writeFuseFile(limited, "/f", Uint8Array.of(1, 2))).rejects.toMatchObject({ code: "ENOSPC" });
  await writeFuseFile(fs, "/f", new Uint8Array());
  const handles = [];
  try {
    for (let i = 0; i < 17; i++) handles.push(await openFuseFile(fs, "/f", { flag: "r" }));
  } finally { await Promise.all(handles.map(handle => handle.release())); }
});

it("mount transfers retain bounded incremental reads without a file quota", async () => {
  const { createMountFuseFileSystem } = await import("../src/fs/mount/index.js");
  const reader = createMemoryFuseFileSystem(), writer = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(65537).fill(42);
  await writeFuseFile(reader, "/f", bytes);
  const read = vi.spyOn(reader, "read");
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/from", core: reader, readOnly: false },
    { path: "/to", core: writer, readOnly: false },
  ]);
  try {
    await writeFuseFile(fs, "/to/f", readFuseFileStream(fs, "/from/f", { chunkSize: 1024 }));
    expect(read.mock.calls.length).toBeGreaterThan(64);
    expect(read.mock.calls.every(call => call[3] <= 1024)).toBe(true);
    expect(await readFuseFile(writer, "/f")).toEqual(bytes);
  } finally { await fs.destroy(); await reader.destroy(); await writer.destroy(); await root.destroy(); }
});

it("object staging has no default page-count quota when only bytes are limited", async () => {
  const { fs } = await objectPublicationFixture(false, 5000, undefined, { chunkBytes: 1 });
  const handle = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  try { expect(await fs.write!(handle.ino, handle.fh, 0n, new Uint8Array(4097))).toBe(4097); }
  finally { await handle.release(); }
  const { fs: limited } = await objectPublicationFixture(false, 5000, undefined, { chunkBytes: 1, maxStagedPages: 1 });
  const writer = await openFuseFile(limited, "/file", { flag: "r", access: "write" });
  try { await expect(limited.write!(writer.ino, writer.fh, 0n, Uint8Array.of(1, 2))).rejects.toMatchObject({ code: "ENOSPC" }); }
  finally { await writer.release({ discard: true }); }
});

it.each([undefined, Infinity])("S3 namespace manifest quota is disabled with %s", async maxManifestBytes => {
  const client = new MockS3Client({ buckets: ["owned"] });
  const options = { client, bucket: "owned", key: "manifest.json", ...(maxManifestBytes === undefined ? {} : { maxManifestBytes }) };
  const fs = await createS3NamespaceFileSystem(options);
  // JSON encodes every 255 as four bytes, exceeding the former 4 MiB ceiling.
  const bytes = new Uint8Array(1024 * 1024 + 1).fill(255);
  await writeFuseFile(fs, "/large", bytes);
  const reopened = await createS3NamespaceFileSystem(options);
  const restored = await readFuseFile(reopened, "/large");
  expect(restored.byteLength).toBe(bytes.byteLength);
  expect(restored.every(byte => byte === 255)).toBe(true);
  await expect(createS3NamespaceFileSystem({ ...options, maxManifestBytes: 4 * 1024 * 1024 }))
    .rejects.toMatchObject({ code: "EFBIG" });
});
