import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { defaultStorageCacheBytes, PagedStorage, PagedStorageCache } from "./storage.js";

it("defaults to an 8 MiB resident cache budget", () => {
  expect(defaultStorageCacheBytes).toBe(8388608);
});

it("allocates the independent byte budget lazily and spills only beyond it", async () => {
  const fs = createMemoryFuseFileSystem();
  const open = vi.spyOn(fs, "createAnonymous");
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal });
  try {
    expect(open).not.toHaveBeenCalled();
    await storage.append(new Uint8Array(defaultStorageCacheBytes - 8).fill(37));
    expect(open).not.toHaveBeenCalled();
    await storage.append(new Uint8Array([42]));
    expect(open).toHaveBeenCalledTimes(1);
    expect(await storage.read(8, 1)).toEqual(new Uint8Array([37]));
    expect(await storage.read(defaultStorageCacheBytes, 1)).toEqual(new Uint8Array([42]));
  } finally { await storage.close(); }
});

it.each([16384, 49152, 65536])("shares the byte budget with %i-byte pages across live stores", async pageBytes => {
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(undefined, pageBytes);
  const context = { fs, cwd: "/", env: {}, signal: new AbortController().signal };
  const stores = [new PagedStorage(context, undefined, cache), new PagedStorage(context, undefined, cache)];
  const open = vi.spyOn(fs, "createAnonymous");
  const capacity = Math.floor(defaultStorageCacheBytes / pageBytes) * pageBytes;
  try {
    expect(cache.residentBytes).toBe(0);
    await stores[0]!.append(new Uint8Array(capacity - 8).fill(37));
    expect(open).not.toHaveBeenCalled();
    expect(cache.residentBytes).toBe(capacity);
    await stores[1]!.append(new Uint8Array([42]));
    expect(open).toHaveBeenCalledTimes(1);
    expect(cache.residentBytes).toBe(capacity);
    expect(await stores[0]!.read(8, 1)).toEqual(new Uint8Array([37]));
    expect(await stores[1]!.read(8, 1)).toEqual(new Uint8Array([42]));
    expect(cache.residentBytes).toBeLessThanOrEqual(defaultStorageCacheBytes);
  } finally { await Promise.all(stores.map(storage => storage.close())); }
  expect(cache.residentBytes).toBe(0);
});

it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects explicit invalid capacity %s", maxPages => {
  const fs = createMemoryFuseFileSystem();
  expect(() => new PagedStorageCache(maxPages)).toThrow(RangeError);
  expect(() => new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, maxPages)).toThrow(RangeError);
});
