import assert from "node:assert/strict";
import test from "node:test";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { convert } from "./fixtures.js";
import { StoredNames } from "./stored-names.js";
import { TextStore } from "./stored-text.js";

test("command inherits the owning storage capacity and releases resident pages", async t => {
  const stores = new Set<PagedStorage>();
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    stores.add(this);
    return allocate.call(this, length);
  });
  const result = await convert('<p title="stored">hello</p>');
  assert.equal(result.stdout, "hello\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(stores.size, 1);
  const expected = new PagedStorage(result.context);
  try {
    for (const storage of stores) {
      assert.equal(Reflect.get(storage, "maxPages"), Reflect.get(expected, "maxPages"));
      assert.equal((Reflect.get(storage, "pages") as Map<number, unknown>).size, 0);
    }
  } finally { await expected.close(); }
});

test("stored names inherit the owning table entry capacity", async () => {
  const { context } = await convert("");
  const storage = new PagedStorage(context, 1);
  try {
    const text = new TextStore(storage), names = new StoredNames(storage, text);
    const table = Reflect.get(names, "buckets") as IntegerTable;
    assert.equal(Reflect.get(table, "maxEntries"), Reflect.get(new IntegerTable(storage), "maxEntries"));
    const name = await text.from("example");
    const first = await names.find(name, true);
    await names.set(first.entry, 42);
    assert.deepEqual(await names.find(await text.from("example")), { entry: first.entry, fresh: false });
    assert.equal(await names.value(first.entry), 42);
  } finally { await storage.close(); }
});
