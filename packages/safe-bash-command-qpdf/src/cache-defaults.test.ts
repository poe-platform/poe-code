import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { defaultStorageCacheBytes, IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, cosDict, cosName, dictSet } from "@poe-code/pdf-ast";
import { pageDisplayParts } from "./page-display.js";

it("page inspection inherits storage and table capacities and releases backing", async t => {
  const fs = createMemoryFuseFileSystem(), input = PdfDocument.create();
  const page = input.addPage([100, 100]);
  const form = input.cos.allocateObject(cosDict({ Subtype: cosName("Form"), Resources: cosDict({}) }));
  dictSet(page.dict, "Resources", cosDict({ XObject: cosDict({ Form: form }) }));
  await writeFuseFile(fs, "/in.pdf", input.save());
  const source = await PdfFileSource.open(fs, "/in.pdf");
  const storage = { fs, directory: "/" }, signal = new AbortController().signal;
  const document = await PdfRetainedDocument.open(source, storage, { signal });
  const cursor = document.pages(), first = await cursor.next();
  assert.equal(first.done, false);
  await cursor.return();
  const pages = [first.value!];
  t.mock.method(document, "pages", async function* () { yield* pages; });
  const stores = new Set<PagedStorage>(), tables = new Set<IntegerTable>();
  const close = PagedStorage.prototype.close, get = IntegerTable.prototype.get;
  t.mock.method(PagedStorage.prototype, "close", function (this: PagedStorage) {
    stores.add(this); return close.call(this);
  });
  t.mock.method(IntegerTable.prototype, "get", function (this: IntegerTable, key: bigint) {
    if (Reflect.get(this, "storage") instanceof PagedStorage) tables.add(this);
    return get.call(this, key);
  });
  try {
    let output = "";
    for await (const part of pageDisplayParts(document, storage, 10, true, signal)) output += part;
    assert.ok(output.startsWith(`page 1: ${pages[0]!.reference!.objectNumber} ${pages[0]!.reference!.generationNumber} R\n  content:\n`));
    assert.ok(stores.size > 0);
    assert.ok(tables.size > 0);
    for (const table of tables) {
      const store: PagedStorage = Reflect.get(table, "storage");
      assert.ok(stores.has(store));
      assert.equal(Reflect.get(store, "maxPages"), Math.floor(defaultStorageCacheBytes / Reflect.get(store, "pageBytes")));
      assert.equal(Reflect.get(store, "pages").size, 0);
    }
    const backing = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    const defaults = new IntegerTable(backing);
    for (const table of tables) assert.equal(Reflect.get(table, "maxEntries"), Reflect.get(defaults, "maxEntries"));
    await backing.close();
  } finally { await document.close(); await source.close(); }
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()), ["in.pdf"]);
});
