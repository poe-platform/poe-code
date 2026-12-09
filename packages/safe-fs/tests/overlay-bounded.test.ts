import { expect, test, vi, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createS3FuseFileSystem, createS3Transport, MockS3Client } from "../src/fs/s3/index.js";
import { readFuseFile, writeFuseFile, openFuseFile, statFusePath, readFuseDirectory, resolveFusePath } from "../src/fs/fuse-runtime.js";
import { linkFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";
import { boundedFileSystem } from "./fixtures/bounded-filesystem.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";

const chunk = new Uint8Array(65536).fill(7);
function overlay(lower: FuseFileSystem, upper: FuseFileSystem) {
  const fs = createOverlayFuseFileSystem({ lower, upper });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return fs;
}

for (const operation of ["chmod", "append", "truncate"] as const) {
  test(`${operation} copies lower bytes through retained ranges`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", chunk);
    const read = vi.spyOn(lower, "read");
    const fs = overlay(lower, upper);
    if (operation === "chmod") await setattrFusePath(fs, "/file", { mode: 0o600 });
    if (operation === "append") await writeFuseFile(fs, "/file", toByteSource(chunk), { flag: "a" });
    if (operation === "truncate") await setattrFusePath(fs, "/file", { size: BigInt(chunk.length + 17) });
    const bytes = await readFuseFile(upper, "/file");
    expect(bytes.length).toBe(operation === "chmod" ? chunk.length : operation === "append" ? chunk.length * 2 : chunk.length + 17);
    expect(bytes.subarray(0, chunk.length)).toEqual(chunk);
    if (operation === "truncate") expect(bytes.subarray(chunk.length)).toEqual(new Uint8Array(17));
    expect(read.mock.calls.every(([, , , length]) => length <= 65536)).toBe(true);
  });
}

test("upper without write support refuses streaming before consuming input", async () => {
  const upper = createMemoryFuseFileSystem();
  const fs = overlay(createMemoryFuseFileSystem(), { ...upper, write: undefined });
  const next = vi.fn(async () => ({ done: true as const, value: undefined }));
  await expect(writeFuseFile(fs, "/file", { [Symbol.asyncIterator]: () => ({ next }) })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(next).not.toHaveBeenCalled();
  expect(await readFuseDirectory(upper, "/")).toEqual([]);
});

test("memory stream replacement retains inode and hardlink identity", async () => {
  const upper = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/file", chunk); await linkFusePath(upper, "/file", "/alias");
  const fs = overlay(createMemoryFuseFileSystem(), upper);
  const before = await resolveFusePath(fs, "/file");
  await fs.publish!(fs.root, new TextEncoder().encode("file"), toByteSource(new Uint8Array([42])), { expected: before.attr.revision!, preserveIdentity: true });
  expect((await resolveFusePath(fs, "/file")).ino).toBe(before.ino);
  expect(await readFuseFile(upper, "/alias")).toEqual(new Uint8Array([42]));
});

for (const size of [128 * 1024, 2 * 1024 * 1024]) {
  test(`copy-up and resize use fixed chunks for ${size} external bytes`, async () => {
    const lower = boundedFileSystem(), upper = boundedFileSystem();
    await lower.seed("/file", size);
    const fs = overlay(lower.fs, upper.fs);
    await setattrFusePath(fs, "/file", { mode: 0o600 });
    expect([...upper.records.values()]).toEqual([{ size, nonzero: size }]);
    await setattrFusePath(fs, "/file", { size: BigInt(size + 17) });
    expect([...upper.records.values()]).toEqual([{ size: size + 17, nonzero: size }]);
    await setattrFusePath(fs, "/file", { size: 17n });
    expect([...upper.records.values()]).toEqual([{ size: 17, nonzero: 17 }]);
    for (const backend of [lower, upper]) {
      expect(backend.metrics.maxRead).toBeLessThanOrEqual(65536);
      expect(backend.metrics.maxWrite).toBeLessThanOrEqual(65536);
      expect(backend.metrics.payloadStored).toBe(0);
      expect(backend.metrics.openHandles).toBe(0);
      expect(backend.records.size).toBe(1);
    }
  });
}

for (const failure of ["sink", "abort"] as const) {
  test(`${failure} releases retained reads and leaves no published copy`, async () => {
    const lower = boundedFileSystem(), upper = boundedFileSystem();
    await lower.seed("/file", 131072);
    const fs = overlay(lower.fs, upper.fs);
    const controller = new AbortController(), reason = new Error(failure);
    upper.injectWrite(() => { if (failure === "abort") controller.abort(reason); else throw reason; });
    await expect(setattrFusePath(fs, "/file", { mode: 0o600 }, { signal: controller.signal })).rejects.toBe(reason);
    expect(lower.metrics.openHandles).toBe(0);
    expect(upper.records.size).toBe(0);
    expect((await statFusePath(fs, "/file")).size).toBe(131072n);
  });
}

test("slow sink applies backpressure to reused input chunks and closes failed source", async () => {
  const upper = boundedFileSystem(), lower = boundedFileSystem();
  const fs = overlay(lower.fs, upper.fs);
  let produced = 0, peak = 0, closed = false;
  const source = async function* () {
    const reused = new Uint8Array(65536).fill(7);
    try {
      for (let index = 0; index < 8; index++) {
        produced += reused.length; peak = Math.max(peak, produced - upper.metrics.writes * reused.length);
        yield reused;
      }
    } finally { closed = true; }
  };
  await writeFuseFile(fs, "/file", source());
  expect(peak).toBe(65536); expect(closed).toBe(true);
  expect([...upper.records.values()]).toEqual([{ size: 8 * 65536, nonzero: 8 * 65536 }]);
  closed = false; upper.injectWrite(() => { throw new Error("sink"); });
  await expect(writeFuseFile(fs, "/file", source())).rejects.toThrow("sink");
  expect(closed).toBe(true); expect(upper.records.size).toBe(1);
});

test("quota refuses unsupported append before acquiring the source", async () => {
  const backend = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem({ ...backend, append: undefined }, { maxBytes: 1048576 });
  onTestFinished(async () => { await fs.destroy(); await backend.destroy(); });
  let consumed = false;
  await expect(writeFuseFile(fs, "/file", (async function* () { consumed = true; yield chunk; })(), { flag: "a" })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(consumed).toBe(false);
  expect(await readFuseDirectory(backend, "/")).toEqual([]);
});

test("memory publication transfers storage without a third payload allocation", async () => {
  const upper = createMemoryFuseFileSystem({ maxRetainedBytes: 2 * 65536 + 8192 });
  await writeFuseFile(upper, "/file", chunk);
  const fs = overlay(createMemoryFuseFileSystem(), upper);
  const file = await fs.lookup(fs.root, new TextEncoder().encode("file"));
  await fs.publish!(fs.root, new TextEncoder().encode("file"), toByteSource(chunk), { expected: file.attr.revision!, preserveIdentity: true });
  expect((await fs.getattr(file.ino)).size).toBe(65536n);
});

test("S3 and quota enforce the bounded writable image during append", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const backend = createS3FuseFileSystem({ bucket: "bucket", maxReadBytes: 65536, transport: createS3Transport(client, { streamingRead: true, streamingWrite: true, conditionalPut: true }) });
  const fs = createQuotaFuseFileSystem(backend, { maxBytes: 1048576 });
  onTestFinished(async () => { await fs.destroy(); await backend.destroy(); });
  await writeFuseFile(backend, "/file", chunk);
  for (const core of [backend, fs]) {
    const file = await openFuseFile(core, "/file", { flag: "a", access: "write", writeOperation: "append" });
    try { await expect(core.append!(file.ino, file.fh, new Uint8Array([7]))).rejects.toMatchObject({ code: "EFBIG" }); }
    finally { await file.release(); }
    expect(await readFuseFile(core, "/file")).toEqual(chunk);
  }
});

test("quota refuses missing native writes before consuming input", async () => {
  const backend = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem({ ...backend, write: undefined }, { maxBytes: 1048576 });
  onTestFinished(async () => { await fs.destroy(); await backend.destroy(); });
  let consumed = false;
  await expect(writeFuseFile(fs, "/file", (async function* () { consumed = true; yield chunk; })())).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(consumed).toBe(false);
});

test("failed atomic input leaves existing upper contents and identity intact", async () => {
  const upper = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/file", new Uint8Array([9]));
  const fs = overlay(createMemoryFuseFileSystem(), upper);
  const before = await fs.lookup(fs.root, new TextEncoder().encode("file")), reason = new Error("source failed");
  await expect(fs.publish!(fs.root, new TextEncoder().encode("file"), (async function* () { yield chunk; throw reason; })(), { expected: before.attr.revision!, preserveIdentity: true })).rejects.toBe(reason);
  expect((await fs.lookup(fs.root, new TextEncoder().encode("file"))).ino).toBe(before.ino);
  expect(await readFuseFile(fs, "/file")).toEqual(new Uint8Array([9]));
  expect((await readFuseDirectory(upper, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["file"]);
});
