import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { defaultStorageCacheBytes, PagedStorage, PagedStorageCache } from "./storage.js";

it("defaults to an 8 MiB resident cache budget", () => {
  expect(defaultStorageCacheBytes).toBe(8388608);
});

it.each([undefined, 2])("writes only the eviction victim with independent capacity %s", async maxPages => {
  const fs = createMemoryFuseFileSystem();
  const open = vi.spyOn(fs, "createAnonymous");
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, maxPages);
  const write = vi.spyOn(fs, "write");
  const capacity = maxPages === undefined ? defaultStorageCacheBytes : maxPages * 16384;
  try {
    expect(open).not.toHaveBeenCalled();
    await storage.append(new Uint8Array(capacity - 8).fill(37));
    expect(open).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    await storage.append(new Uint8Array([42]));
    expect(open).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![3].byteLength).toBe(16384);
    expect(await storage.read(8, 1)).toEqual(new Uint8Array([37]));
    expect(await storage.read(capacity, 1)).toEqual(new Uint8Array([42]));
    write.mockClear();
  } finally { await storage.close(); }
  expect(write).not.toHaveBeenCalled();
});

it.each([[undefined, 16384], [undefined, 49152], [undefined, 65536], [2, 16384]] as const)("writes only the shared eviction victim with capacity %s and %i-byte pages", async (maxPages, pageBytes) => {
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(maxPages, pageBytes);
  const context = { fs, cwd: "/", env: {}, signal: new AbortController().signal };
  const stores = [new PagedStorage(context, undefined, cache), new PagedStorage(context, undefined, cache)];
  const open = vi.spyOn(fs, "createAnonymous");
  const write = vi.spyOn(fs, "write");
  const capacity = (maxPages ?? Math.floor(defaultStorageCacheBytes / pageBytes)) * pageBytes;
  try {
    expect(cache.residentBytes).toBe(0);
    await stores[0]!.append(new Uint8Array(capacity - 8).fill(37));
    expect(open).not.toHaveBeenCalled();
    expect(cache.residentBytes).toBe(capacity);
    expect(write).not.toHaveBeenCalled();
    await stores[1]!.append(new Uint8Array([42]));
    expect(open).toHaveBeenCalledTimes(1);
    expect(cache.residentBytes).toBe(capacity);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![3].byteLength).toBe(pageBytes);
    expect(await stores[0]!.read(8, 1)).toEqual(new Uint8Array([37]));
    expect(await stores[1]!.read(8, 1)).toEqual(new Uint8Array([42]));
    expect(cache.residentBytes).toBeLessThanOrEqual(defaultStorageCacheBytes);
    write.mockClear();
  } finally { await Promise.all(stores.map(storage => storage.close())); }
  expect(write).not.toHaveBeenCalled();
  expect(cache.residentBytes).toBe(0);
});

it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects explicit invalid capacity %s", maxPages => {
  const fs = createMemoryFuseFileSystem();
  expect(() => new PagedStorageCache(maxPages)).toThrow(RangeError);
  expect(() => new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, maxPages)).toThrow(RangeError);
});
