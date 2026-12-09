import { afterEach, expect, it, vi } from "vitest";
import { createObjectFilePublicationConformanceCases } from "../src/testing/object-publication.js";
import { ObjectIoMetrics, measureObjectIoStore } from "../src/testing/object-io-metrics.js";
import { toByteSource } from "../src/contracts/io.js";
import { createObjectPublicationFuseFileSystem, type ObjectPublicationStore } from "../src/fs/object-publication/fuse.js";
import { openFuseFile, writeFuseFile, readFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { renameFusePath, removeFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { createR2StagingFixture } from "./integration/object-staging-workerd.fixture.mjs";

afterEach(() => vi.unstubAllGlobals());

function requireStaging(store: ObjectPublicationStore): asserts store is ObjectPublicationStore & Required<Pick<ObjectPublicationStore, "createStaging">> {
  if (typeof store.createStaging !== "function") throw new Error("R2 spill fixture must provide staging");
}

function fixture() {
  vi.stubGlobal("FixedLengthStream", class extends TransformStream { constructor(_size: number) { super(); } });
  const objects = new Map<string, Uint8Array>();
  const bucket = {
    async put(key: string, source: Uint8Array | ReadableStream<Uint8Array>) {
      if (source instanceof Uint8Array) { objects.set(key, source.slice()); return; }
      const chunks: Uint8Array[] = [];
      for await (const chunk of source) chunks.push(chunk.slice());
      const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      objects.set(key, bytes);
    },
    async get(key: string, options?: { range: { offset: number; length: number } }) {
      const bytes = objects.get(key);
      return bytes && { async arrayBuffer() {
        const range = options?.range;
        return (range ? bytes.slice(range.offset, range.offset + range.length) : bytes.slice()).buffer;
      } };
    },
    async delete(keys: string | string[]) {
      for (const key of typeof keys === "string" ? [keys] : keys) objects.delete(key);
    },
    async list({ prefix }: { prefix: string }) {
      return { objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false };
    },
  };
  const backend = createR2StagingFixture(bucket, { chunkBytes: 4, delayed: false, spill: true });
  const store: typeof backend.store & ObjectPublicationStore = backend.store;
  requireStaging(store);
  return { ...backend, store, bucket, async dispose() { await backend.dispose(); expect(objects.size).toBe(0); } };
}

for (const entry of createObjectFilePublicationConformanceCases({ createFixture: fixture, requireStaging: true })) {
  it(entry.name, entry.run);
}

it("provides canonical metadata for the retained published object", async () => {
  const backend = fixture();
  const file = await backend.store.create!(backend.store.root, new TextEncoder().encode("stat"), { flag: "wx", access: "readwrite", mode: 0o600 });
  const version = await backend.store.publishVersion!(file.ino, file.fh, file.attr.revision!, toByteSource(new Uint8Array([1])), { size: 1n, mode: 0o600 });
  try {
    const stat = await statFusePath(backend.store, '/stat');
    expect(stat).toEqual(version.stat);
    expect(stat).toMatchObject({ type: "file", nlink: 1n, size: 1n });
    expect(stat.mode! & 0o7777).toBe(0o600);
  } finally { await version.close(); await backend.store.release(file.ino, file.fh); await backend.store.forget(file.ino, 1); await backend.dispose(); }
});

it("physical fixture metadata does not advertise removed namespace publication methods", async () => {
  const backend = fixture();
  try {
    expect(backend.store.publish).toBeUndefined();
    expect((await backend.store.getattr(backend.store.root)).atomicPublication).toBe(false);
    expect((await backend.store.getattr(backend.store.root)).preserveIdentityPublication).toBe(false);
  } finally { await backend.dispose(); }
});

it("a rejected backend upload cannot strand a backpressured publication pump", { timeout: 250 }, async () => {
  const backend = fixture();
  const reason = new Error("backend upload failed");
  vi.spyOn(backend.bucket, "put").mockRejectedValue(reason);
  const file = await backend.store.create!(backend.store.root, new TextEncoder().encode("failed"), { flag: "wx", access: "readwrite" });
  try {
    await expect(backend.store.publishVersion!(file.ino, file.fh, file.attr.revision!, toByteSource(new Uint8Array([1, 2, 3, 4])), { size: 4n, mode: 0o600 })).rejects.toBe(reason);
    expect((await backend.store.getattr(file.ino)).size).toBe(0n);
  } finally { await backend.store.release(file.ino, file.fh); await backend.store.forget(file.ino, 1); await backend.dispose(); }
});

it("uses a fresh R2 key for every acknowledged page revision and truncation", async () => {
  const backend = fixture();
  const uploads = vi.spyOn(backend.bucket, "put");
  const store: ObjectPublicationStore = backend.store;
  const file = await store.create!(store.root, new TextEncoder().encode("pages"), { flag: "wx", access: "readwrite" });
  const stage = await store.createStaging!(file.ino, file.fh, { chunkBytes: 4, maxFileBytes: 16 });
  try {
    await stage.writePage(0n, new Uint8Array([1, 2, 3, 4]));
    await stage.writePage(0n, new Uint8Array([5, 6, 7, 8]));
    expect(await stage.readPage(0n)).toEqual(new Uint8Array([5, 6, 7, 8]));
    await stage.truncate(2n);
    expect(await stage.readPage(0n)).toEqual(new Uint8Array([5, 6, 0, 0]));
    const keys = uploads.mock.calls.map(([key]) => key);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(keys.length);
  } finally { await stage.close(); await backend.store.release(file.ino, file.fh); await backend.store.forget(file.ino, 1); await backend.dispose(); }
});

it("keeps the acknowledged revision after a cancelled upload and drains orphaned revisions", async () => {
  const backend = fixture();
  const store: ObjectPublicationStore = backend.store;
  const file = await store.create!(store.root, new TextEncoder().encode("cancelled"), { flag: "wx", access: "readwrite" });
  const stage = await store.createStaging!(file.ino, file.fh, { chunkBytes: 4, maxFileBytes: 16 });
  const controller = new AbortController();
  const reason = new Error('cancelled after upload');
  try {
    await stage.writePage(0n, new Uint8Array([1, 2, 3, 4]));
    const put = backend.bucket.put.bind(backend.bucket);
    vi.spyOn(backend.bucket, "put").mockImplementationOnce(async (...args) => {
      await put(...args);
      controller.abort(reason);
    });
    await expect(stage.writePage(0n, new Uint8Array([5, 6, 7, 8]), { signal: controller.signal })).rejects.toBe(reason);
    expect(await stage.readPage(0n)).toEqual(new Uint8Array([1, 2, 3, 4]));
  } finally { await stage.close(); await backend.store.release(file.ino, file.fh); await backend.store.forget(file.ino, 1); await backend.dispose(); }
});

it("separates descriptor page I/O, publication and retained version reads by phase", async () => {
  const backend = fixture();
  const metrics = new ObjectIoMetrics();
  const store = measureObjectIoStore(backend.store, metrics);
  const file = await store.create!(store.root, new TextEncoder().encode("measured"), { flag: "wx", access: "readwrite" });
  const stage = await store.createStaging!(file.ino, file.fh, { chunkBytes: 4, maxFileBytes: 16 });
  try {
    metrics.phase("guestWrite");
    await stage.writePage(0n, new Uint8Array([1, 2, 3, 4]));
    metrics.phase("publication");
    const page = await stage.readPage(0n);
    const published = await store.publishVersion!(file.ino, file.fh, file.attr.revision!, toByteSource(page!), { size: 4n, mode: 0o600 });
    await published.close();
    metrics.phase("guestReadback");
    const retained = await store.acquireVersion(file.ino, file.fh, {});
    try { expect(await retained.read(0n, 4)).toEqual(page); }
    finally { await retained.close(); }
    const phases = metrics.snapshot();
    expect(phases.guestWrite!.operations["staging.writePage"]!.count).toBe(1);
    expect(phases.publication!.operations["staging.readPage"]!.count).toBe(1);
    expect(phases.publication!.operations["store.publishVersion"]!.count).toBe(1);
    expect(phases.guestReadback!.operations["version.read"]!.count).toBe(1);
    expect(phases.guestReadback!.operations["store.acquireVersion"]!.count).toBe(1);
  } finally { await stage.close(); await backend.store.release(file.ino, file.fh); await backend.store.forget(file.ino, 1); await backend.dispose(); }
});

it("instrumentation preserves native no-follow traversal", async () => {
  const backend = fixture();
  const store = measureObjectIoStore(backend.store, new ObjectIoMetrics());
  const filesystem = createObjectPublicationFuseFileSystem(store, { chunkBytes: 4 });
  try {
    await writeFuseFile(filesystem, '/plain', new Uint8Array([42]));
    await symlinkFusePath(filesystem, '/plain', '/link');
    const acquire = vi.spyOn(store, 'acquireVersion');
    await expect(openFuseFile(filesystem, '/link', { flag: 'r', noFollow: true })).rejects.toMatchObject({ code: 'ELOOP' });
    expect(acquire).not.toHaveBeenCalled();
    const file = await openFuseFile(filesystem, '/plain', { flag: 'r', noFollow: true });
    try { expect(await filesystem.read(file.ino, file.fh, 0n, 1)).toEqual(Uint8Array.of(42)); }
    finally { await file.release(); }
  } finally { await filesystem.destroy(); await backend.dispose(); }
});

it("physical versions remain bound to retained inodes across rename and unlink", async () => {
  const backend = fixture();
  const fs = createObjectPublicationFuseFileSystem(backend.store, { chunkBytes: 4 });
  try {
    await writeFuseFile(fs, '/source', Uint8Array.of(1, 2));
    const file = await openFuseFile(fs, '/source', { flag: 'r', access: 'readwrite' });
    try {
      await renameFusePath(fs, '/source', '/moved');
      await writeFuseFile(fs, '/source', Uint8Array.of(9));
      await fs.write!(file.ino, file.fh, 0n, Uint8Array.of(3));
      await fs.flush!(file.ino, file.fh);
      expect(await readFuseFile(fs, '/moved')).toEqual(Uint8Array.of(3, 2));
      await removeFusePath(fs, '/moved');
      await fs.write!(file.ino, file.fh, 1n, Uint8Array.of(4));
      await fs.flush!(file.ino, file.fh);
      expect(await fs.read(file.ino, file.fh, 0n, 2)).toEqual(Uint8Array.of(3, 4));
      expect(await readFuseFile(fs, '/source')).toEqual(Uint8Array.of(9));
    } finally { await file.release(); }
  } finally { await fs.destroy(); await backend.dispose(); }
});

it("bounds staging retirement batches and injected request latency", async () => {
  const backend = fixture();
  const file = await backend.store.create!(backend.store.root, new TextEncoder().encode("bulk"), { flag: "wx", access: "readwrite" });
  const stage = await backend.store.createStaging!(file.ino, file.fh, { chunkBytes: 4, maxFileBytes: 1000 });
  const remove = backend.bucket.delete.bind(backend.bucket);
  let simulatedLatencyMs = 0;
  const deletions = vi.spyOn(backend.bucket, 'delete').mockImplementation(async keys => {
    simulatedLatencyMs += 7;
    await remove(keys);
  });
  try {
    for (let index = 0; index < 250; index++) await stage.writePage(BigInt(index), new Uint8Array(4));
    await stage.close();
    expect(deletions).toHaveBeenCalledTimes(3);
    expect(deletions.mock.calls.map(([keys]) => Array.isArray(keys) ? keys.length : 1)).toEqual([100, 100, 50]);
    expect(simulatedLatencyMs).toBe(21);
  } finally { await stage.close(); await backend.store.release(file.ino, file.fh); await backend.store.forget(file.ino, 1); await backend.dispose(); }
});
