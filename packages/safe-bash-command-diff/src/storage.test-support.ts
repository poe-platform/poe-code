import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";

/** Exercise real eviction with small explicit capacities, without adding command options. */
export function storageBudget(t: TestContext, pages: number): void {
  const stores = new Set<PagedStorage>(), caches = new Set<PagedStorageCache>();
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    stores.add(this);
    Reflect.set(this, "maxPages", pages);
    const cache: PagedStorageCache | undefined = Reflect.get(this, "cache");
    if (cache) { caches.add(cache); Reflect.set(cache, "maxPages", pages); }
    return allocate.call(this, length);
  });
  const retain = PagedStorageCache.prototype.retain;
  t.mock.method(PagedStorageCache.prototype, "retain", function (this: PagedStorageCache, ...args: Parameters<typeof retain>) {
    retain.apply(this, args);
    assert.ok(this.residentBytes <= pages * this.pageBytes, "shared cache exceeds the explicit budget");
  });
  t.after(() => {
    assert.ok(stores.size > 0);
    for (const storage of stores) assert.equal(Reflect.get(storage, "pages").size, 0, "store released all pages");
    for (const cache of caches) assert.equal(cache.residentBytes, 0, "shared cache released all pages");
  });
}
