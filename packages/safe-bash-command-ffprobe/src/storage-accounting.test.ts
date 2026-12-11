import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes, IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { FlacTags } from "./flac-tags.js";
import { SourceAudioTags } from "./source-tags.js";
import { OggIndex } from "./ogg-index.js";

it("accounts independent tag/index caches using their owning defaults and releases resident pages", async () => {
  const context = { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal };
  const source = { size: 0, async read() { return new Uint8Array(); } };
  const owners = [new FlacTags(source, context), new SourceAudioTags(source, context), new OggIndex(source, context)];
  const stores = owners.map(owner => Reflect.get(owner, "storage") as PagedStorage);
  const entryCapacity = Reflect.get(new IntegerTable(stores[0]!), "maxEntries");
  const tables = owners.flatMap(owner => ["keys", "numeric", "serials"].flatMap(key => {
    const table = Reflect.get(owner, key) as IntegerTable | undefined;
    return table ? [table] : [];
  }));
  const residentBytes = () => stores.reduce((sum, store) => sum + [...(Reflect.get(store, "pages") as Map<number, { bytes: Uint8Array }>).values()]
    .reduce((bytes, page) => bytes + page.bytes.byteLength, 0), 0);
  try {
    expect(residentBytes()).toBe(0);
    expect(new Set(stores).size).toBe(3);
    for (const table of tables) {
      expect(Reflect.get(table, "maxEntries")).toBe(entryCapacity);
      expect(stores).toContain(Reflect.get(table, "storage"));
    }
    for (const store of stores) {
      await store.append(new Uint8Array(defaultStorageCacheBytes - 8));
    }
    expect(residentBytes()).toBe(stores.length * defaultStorageCacheBytes);
    // Crossing each independent budget evicts within that store, not another owner's cache.
    for (const store of stores) await store.append(Uint8Array.of(42));
    expect(residentBytes()).toBe(stores.length * defaultStorageCacheBytes);
    for (const store of stores) expect(await store.read(defaultStorageCacheBytes, 1)).toEqual(Uint8Array.of(42));
  } finally { await Promise.all(owners.map(owner => owner.close())); }
  expect(residentBytes()).toBe(0);
});
