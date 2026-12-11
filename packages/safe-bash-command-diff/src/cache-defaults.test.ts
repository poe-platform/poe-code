import assert from "node:assert/strict";
import test from "node:test";
import { defaultStorageCacheBytes, IntegerTable, PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { run } from "./helpers.test-support.js";

for (const args of [[], ["-l"], ["-i"], ["-I", "^\\(a*\\)x\\1$"], ["-rq", "-x", "unused*"]]) {
  test(`diff inherits storage and table defaults: ${args}`, async t => {
    // The document engine owns its own defaults; this regression covers diff's stores.
    const documents = new Set<PagedStorage>();
    const load = IndexedDocument.prototype.load;
    t.mock.method(IndexedDocument.prototype, "load", function (this: IndexedDocument, ...parameters: Parameters<typeof load>) {
      documents.add(this.data); documents.add(Reflect.get(this, "index"));
      return load.apply(this, parameters);
    });
    const stores = new Set<PagedStorage>(), caches = new Set<PagedStorageCache>();
    const allocate = PagedStorage.prototype.allocate;
    t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
      if (!documents.has(this)) stores.add(this);
      const cache: PagedStorageCache | undefined = Reflect.get(this, "cache");
      if (cache) caches.add(cache);
      return allocate.call(this, length);
    });
    const table = new IntegerTable({ allocate() { return 8; }, async read() { return new Uint8Array(8); }, async write() {} });
    const set = IntegerTable.prototype.set;
    const tables = new Set<IntegerTable>();
    t.mock.method(IntegerTable.prototype, "set", function (this: IntegerTable, ...parameters: Parameters<typeof set>) {
      tables.add(this);
      return set.apply(this, parameters);
    });
    const directory = args[0] === "-rq";
    const result = await run("diff", [...args, "left", "right"], {
      files: directory ? { "left/a": "old\n", "right/a": "new\n" } : { left: "axa\nold\n", right: "axa\nnew\n" },
    });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(stores.size > 0);
    if (directory || args[0] === "-I") assert.ok(caches.size > 0);
    if (args[0] === "-I") assert.ok(tables.size > 0);
    for (const storage of stores) {
      assert.equal(Reflect.get(storage, "maxPages"), Math.floor(defaultStorageCacheBytes / Reflect.get(storage, "pageBytes")));
    }
    for (const cache of caches) {
      assert.equal(Reflect.get(cache, "maxPages"), Math.floor(defaultStorageCacheBytes / cache.pageBytes));
      assert.equal(cache.residentBytes, 0, "shared pages are released");
    }
    for (const actual of tables) assert.equal(Reflect.get(actual, "maxEntries"), Reflect.get(table, "maxEntries"));
  });
}
