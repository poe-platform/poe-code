import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { defaultStorageCacheBytes, IntegerTable, PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";
import { storedXmlToJson } from "./stored-json.js";
import { parseQuery } from "./query.js";
import { TextValue } from "./text-value.js";

for (const pages of [undefined, 1, 3]) for (const recover of [false, true])
test(`document and shared parser caches inherit defaults and preserve explicit pages (${pages}, recovery=${recover})`, async t => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const context = { fs, cwd: "/", env: {}, signal };
  const reference = new PagedStorage(context, pages), parserReference = new PagedStorage(context);
  const cacheReference = new PagedStorageCache();
  const stores = new Set<PagedStorage>(), caches = new Set<PagedStorageCache>();
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    const cache = Reflect.get(this, "cache") as PagedStorageCache | undefined;
    assert.equal(Reflect.get(this, "maxPages"), Reflect.get(cache ? parserReference : reference, "maxPages"));
    if (cache) {
      assert.equal(Reflect.get(cache, "maxPages"), Reflect.get(cacheReference, "maxPages"));
      assert.ok(cache.residentBytes <= defaultStorageCacheBytes);
      caches.add(cache);
    }
    stores.add(this);
    return allocate.call(this, length);
  });
  const write = PagedStorage.prototype.write;
  const documentBytes = Reflect.get(reference, "maxPages") * Reflect.get(reference, "pageBytes");
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, ...args: Parameters<typeof write>) {
    await write.apply(this, args);
    const resident = [...stores].reduce((bytes, store) => bytes + Reflect.get(store, "pages").size * Reflect.get(store, "pageBytes"), 0);
    assert.ok(resident <= documentBytes + defaultStorageCacheBytes, "aggregate document and parser page budget");
  });
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const document = await StoredXmlDocument.parse(["<r><x>value</x></r>"], context, budget, pages, recover ? () => {} : undefined);
  try {
    assert.equal(stores.size, recover ? 2 : 3);
    assert.equal(caches.size, 1);
    assert.equal([...caches][0]!.residentBytes, 0, "source and frames retire before output");
    assert.equal(await new StoredXPath(document, budget).scalar(await parseQuery("string(/r/x)", budget)), "value");
  } finally { await document.close(); await reference.close(); await parserReference.close(); }
  for (const store of stores) assert.equal(Reflect.get(store, "pages").size, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const operation of ["xpath", "json", "translate"])
test(`${operation} tables inherit the owning entry capacity`, async t => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const document = await StoredXmlDocument.parse(["<r>" + "<x>value</x>".repeat(160) + "</r>"], { fs, cwd: "/", env: {}, signal }, budget, 1);
  const reference = new IntegerTable(document.storage), tables = new Set<IntegerTable>();
  const set = IntegerTable.prototype.set;
  t.mock.method(IntegerTable.prototype, "set", function (this: IntegerTable, ...args: Parameters<typeof set>) {
    assert.equal(Reflect.get(this, "maxEntries"), Reflect.get(reference, "maxEntries"));
    tables.add(this);
    return set.apply(this, args);
  });
  try {
    if (operation === "xpath") {
      assert.equal(await new StoredXPath(document, budget).scalar(await parseQuery("count(//x | //x)", budget)), "160");
    } else if (operation === "json") {
      let output = "";
      for await (const part of storedXmlToJson(document, budget)) output += new TextDecoder().decode(part);
      assert.equal(output, JSON.stringify({ r: { x: Array(160).fill("value") } }) + "\n");
    } else {
      const text = await TextValue.create(["a😀b"], budget, document.storage);
      const search = await TextValue.create(["a".repeat(4097) + "😀"], budget, document.storage);
      const replacement = await TextValue.create(["z"], budget, document.storage);
      assert.equal(await (await text.translate(search, replacement)).string(), "zb");
    }
    assert.ok(tables.size >= (operation === "json" ? 2 : 1));
  } finally { await document.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const pages of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
test(`rejects an invalid explicit page capacity before consuming input: ${pages}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  let consumed = false;
  await assert.rejects(StoredXmlDocument.parse((function* () { consumed = true; yield "<r/>"; })(),
    { fs, cwd: "/", env: {}, signal }, budget, pages), RangeError);
  assert.equal(consumed, false);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
