import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfFileSource } from "./source.js";
import { PdfStagingStorage } from "./staging-budget.js";

it("shares live staging admission across independent sources and reuses released capacity", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = new PdfStagingStorage({ fs: fs, directory: "/scratch" }, 100);
  const first = await PdfFileSource.fromStream(storage.fs, storage.directory, [new Uint8Array(60)]);
  expect(storage.liveBytes).toBe(60);
  await expect(PdfFileSource.fromStream(storage.fs, storage.directory, [new Uint8Array(41)])).rejects.toThrow("staging");
  expect(storage.liveBytes).toBe(60);
  const second = await PdfFileSource.fromStream(storage.fs, storage.directory, [new Uint8Array(40)]);
  expect(storage.liveBytes).toBe(100);
  await first.close(); await first.close(); expect(storage.liveBytes).toBe(40);
  const third = await PdfFileSource.fromStream(storage.fs, storage.directory, [new Uint8Array(60)]);
  await Promise.all([second.close(), third.close()]); expect(storage.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("charges concurrent pending writes before calling the backend", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const core = fs, original = core.write!; let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; }); const entered = vi.fn();
  vi.spyOn(core, "write").mockImplementation(async (...args) => { entered(); await pending; return original(...args); });
  const storage = new PdfStagingStorage({ fs: core, directory: "/scratch" }, 100);
  const a = await storage.fs.createAnonymous!(core.root, 0o600), b = await storage.fs.createAnonymous!(core.root, 0o600);
  const write = storage.fs.write!(a.ino, a.fh, 0n, new Uint8Array(60));
  await expect(storage.fs.write!(b.ino, b.fh, 0n, new Uint8Array(41))).rejects.toThrow("staging");
  expect(entered).toHaveBeenCalledOnce(); expect(storage.liveBytes).toBe(60);
  release(); await write;
  await Promise.all([storage.fs.release(a.ino,a.fh), storage.fs.release(b.ino,b.fh)]);
  await Promise.all([storage.fs.forget(a.ino,1), storage.fs.forget(b.ino,1)]); expect(storage.liveBytes).toBe(0);
});

it("retains admission for uncertain writes until successful retained cleanup", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const core = fs, original = core.write!, failure = new Error("write response lost");
  vi.spyOn(core, "write").mockImplementation(async (...args) => { await original(...args); throw failure; });
  const storage = new PdfStagingStorage({ fs: fs, directory: "/scratch" }, 100);
  await expect(PdfFileSource.fromStream(storage.fs, storage.directory, [new Uint8Array(60)])).rejects.toBe(failure);
  expect(storage.liveBytes).toBe(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("does not refund uncertain cleanup or conceal its original failure", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const core = fs, release = core.release, failure = new Error("cleanup unavailable");
  vi.spyOn(core, "release").mockImplementation(async (...args) => { await release(...args); throw failure; });
  const storage = new PdfStagingStorage({ fs: fs, directory: "/scratch" }, 100);
  const source = await PdfFileSource.fromStream(storage.fs, storage.directory, [new Uint8Array(60)]);
  await expect(source.close()).rejects.toBe(failure); expect(storage.liveBytes).toBe(60);
  await expect(source.close()).rejects.toBe(failure); expect(storage.liveBytes).toBe(60);
});

it("accounts for an object index and decoded content in the same operation", async () => {
  const { PdfObjectIndex } = await import("./cos/object-index.js");
  const { parseContentStreamEvents } = await import("./content/range-events.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = new PdfStagingStorage({ fs: fs, directory: "/scratch" }, 128);
  const index = await PdfObjectIndex.build([
    { type: "uncompressed", objectNumber: 1, generationNumber: 0, offset: 10 },
    { type: "uncompressed", objectNumber: 2, generationNumber: 0, offset: 20 },
  ], storage, { chunkBytes: 32, cacheBytes: 32 });
  expect(storage.liveBytes).toBe(64);
  const bytes = new TextEncoder().encode("q ".repeat(40));
  const denied = parseContentStreamEvents([bytes], storage, { chunkBytes: 32 });
  await expect(denied.next()).rejects.toThrow("aggregate staging");
  expect(storage.liveBytes).toBe(64);
  expect(await index.get(2)).toMatchObject({ objectNumber: 2, offset: 20 });
  await index.close(); expect(storage.liveBytes).toBe(0);
  const allowed = parseContentStreamEvents([bytes], storage, { chunkBytes: 32 });
  expect((await allowed.next()).value?.kind).toBe("begin-group"); expect(storage.liveBytes).toBe(bytes.length);
  await allowed.return(); expect(storage.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("admits scratch growth before backend writes and retains other native methods", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  const write = vi.spyOn(core, "write");
  const storage = new PdfStagingStorage({ fs: core, directory: "/" }, 4);
  await expect(storage.fs.getattr(core.root)).resolves.toMatchObject({ type: "directory" });
  const entry = await storage.fs.createAnonymous!(core.root, 0o600);
  await expect(storage.fs.write!(entry.ino, entry.fh, 0n, new Uint8Array(5))).rejects.toThrow("staging");
  expect(write).not.toHaveBeenCalled(); expect(storage.liveBytes).toBe(0);
  await storage.fs.write!(entry.ino, entry.fh, 0n, new Uint8Array(4));
  expect(storage.liveBytes).toBe(4);
  await storage.fs.release(entry.ino, entry.fh);
  expect(storage.liveBytes).toBe(4);
  await storage.fs.forget(entry.ino, 1); expect(storage.liveBytes).toBe(0);
});

it("accepts a frozen caller core without violating proxy invariants", () => {
  const core = Object.freeze(createMemoryFuseFileSystem());
  const storage = new PdfStagingStorage({ fs: core, directory: "/scratch" }, 100);
  expect(() => storage.fs.createAnonymous).not.toThrow();
  expect("createAnonymous" in storage.fs).toBe(true);
});
