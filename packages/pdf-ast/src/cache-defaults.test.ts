import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { PdfFileSource } from "./source.js";
import { PdfObjectIndex } from "./cos/object-index.js";

it.each([16384, 65536])("inherits the storage byte budget for %i-byte PDF source chunks", async chunkBytes => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array(defaultStorageCacheBytes + chunkBytes));
  const reads = vi.spyOn(fs, "read");
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes });
  try {
    expect(reads).not.toHaveBeenCalled();
    for (let at = 0; at < defaultStorageCacheBytes; at += chunkBytes) await source.read(at, 1);
    const fills = reads.mock.calls.length;
    for (let at = 0; at < defaultStorageCacheBytes; at += chunkBytes) await source.read(at, 1);
    expect(reads).toHaveBeenCalledTimes(fills);
    await source.read(defaultStorageCacheBytes, 1);
    await source.read(0, 1);
    expect(reads).toHaveBeenCalledTimes(fills + 2);
  } finally { await source.close(); }
});

it("inherits the budget for both PDF index maps and releases their resident bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const chunkBytes = 65536;
  const index = await PdfObjectIndex.build(Array.from({ length: 9216 }, (_, objectNumber) => ({
    objectNumber, type: "uncompressed" as const, offset: objectNumber * 10,
  })), { fs, directory: "/" });
  const source = Reflect.get(index, "source") as PdfFileSource;
  const ranges = Reflect.get(index, "ranges") as Map<number, { bytes: Uint8Array }>;
  const cache = Reflect.get(source, "cache") as Map<number, { bytes: Uint8Array }>;
  const reads = vi.spyOn(source, "read");
  try {
    expect(ranges.size).toBe(0);
    expect(cache.size).toBe(0);
    expect(Reflect.get(index, "cachePages") * chunkBytes).toBe(defaultStorageCacheBytes);
    expect(Reflect.get(source, "cachePages") * chunkBytes).toBe(defaultStorageCacheBytes);
    for (let objectNumber = 0; objectNumber < index.size; objectNumber += 128) await index.get(objectNumber);
    reads.mockClear();
    for (let objectNumber = 0; objectNumber < index.size; objectNumber += 128) {
      expect(await index.get(objectNumber)).toMatchObject({ offset: objectNumber * 10 });
    }
    expect(reads).not.toHaveBeenCalled();
    expect([...ranges.values()].reduce((sum, range) => sum + range.bytes.byteLength, 0)).toBe(index.size * 32);
    expect([...cache.values()].reduce((sum, page) => sum + page.bytes.byteLength, 0)).toBe(index.size * 32);
  } finally { reads.mockRestore(); await index.close(); }
  expect(ranges.size).toBe(0);
  expect(cache.size).toBe(0);
});

it("keeps explicit PDF index budgets bounded in both resident maps", async () => {
  const fs = createMemoryFuseFileSystem();
  const index = await PdfObjectIndex.build(Array.from({ length: 16 }, (_, objectNumber) => ({
    objectNumber, type: "uncompressed" as const, offset: objectNumber * 10,
  })), { fs, directory: "/" }, { chunkBytes: 32, cacheBytes: 64 });
  const source = Reflect.get(index, "source") as PdfFileSource;
  const ranges = Reflect.get(index, "ranges") as Map<number, { bytes: Uint8Array }>;
  const cache = Reflect.get(source, "cache") as Map<number, { bytes: Uint8Array }>;
  try {
    for (let objectNumber = 0; objectNumber < index.size; objectNumber++) {
      expect(await index.get(objectNumber)).toMatchObject({ offset: objectNumber * 10 });
      expect(ranges.size).toBeLessThanOrEqual(2);
      expect(cache.size).toBeLessThanOrEqual(2);
    }
    const reads = vi.spyOn(fs, "read");
    expect(await index.get(0)).toMatchObject({ offset: 0 });
    expect(reads).toHaveBeenCalled();
  } finally { await index.close(); }
  expect(ranges.size).toBe(0);
  expect(cache.size).toBe(0);
});

it.each([4096, 5000, 65535])("keeps the small default index page within a %i-byte caller budget", async cacheBytes => {
  const fs = createMemoryFuseFileSystem();
  const index = await PdfObjectIndex.build([{ objectNumber: 1, type: "uncompressed", offset: 9 }],
    { fs, directory: "/" }, { cacheBytes });
  try {
    const source = Reflect.get(index, "source") as PdfFileSource;
    expect(source.chunkBytes).toBe(4096);
    expect(await index.get(1)).toMatchObject({ offset: 9 });
  } finally { await index.close(); await fs.destroy?.(); }
});

it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid explicit PDF cache budget %s", async cacheBytes => {
  const fs = createMemoryFuseFileSystem();
  await expect(PdfFileSource.open(fs, "/input", { cacheBytes })).rejects.toThrow(RangeError);
  await expect(PdfObjectIndex.build([], { fs, directory: "/" }, { cacheBytes })).rejects.toThrow(RangeError);
});
