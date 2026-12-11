import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { defaultStorageCacheBytes, IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import type { CommandContext } from "safe-bash-contracts/command";
import { htmlq } from "./command.js";

for (const removeNodes of [[], ["b"]]) {
  test(`command inherits storage and table capacities with removals: ${removeNodes.length}`, async t => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const reference = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    const table = new IntegerTable(reference);
    let pages = 0, tables = 0, output = "";
    const append = PagedStorage.prototype.append, set = IntegerTable.prototype.set;
    t.mock.method(PagedStorage.prototype, "append", function (this: PagedStorage, ...args: Parameters<typeof append>) {
      assert.equal(Reflect.get(this, "maxPages"), Reflect.get(reference, "maxPages"));
      assert.equal(Reflect.get(this, "maxPages") * Reflect.get(this, "pageBytes"), defaultStorageCacheBytes);
      pages++;
      return append.apply(this, args);
    });
    t.mock.method(IntegerTable.prototype, "set", function (this: IntegerTable, ...args: Parameters<typeof set>) {
      assert.equal(Reflect.get(this, "maxEntries"), Reflect.get(table, "maxEntries"));
      tables++;
      return set.apply(this, args);
    });
    try {
      const result = await htmlq({
        command: "htmlq", args: [], fs, cwd: "/", env: {}, signal,
        stdin: (async function* () { yield new TextEncoder().encode('<p id="a">A<b>B</b></p><p id="c">C</p>'); })(),
        stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
      } as unknown as CommandContext, { selector: "p:nth-child(n):nth-of-type(n)", text: true, removeNodes });
      assert.equal(result.exitCode, 0);
      assert.equal(output, removeNodes.length ? "A\nC\n" : "AB\nC\n");
      assert.ok(pages > 0 && tables > 0);
      assert.ok(result.accounting.retainedBytes >= defaultStorageCacheBytes);
    } finally { await reference.close(); }
  });
}

test("retained admission includes the inherited page budget before parsing", async () => {
  const fs = createMemoryFuseFileSystem();
  let reads = 0;
  const result = await htmlq({
    command: "htmlq", args: [], fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { reads++; yield new TextEncoder().encode("<p>A</p>"); })(),
    stdout: { async write() { assert.fail("Unexpected output"); } },
    stderr: { async write() {} }
  } as unknown as CommandContext, { selector: "p", limits: { retainedBytes: defaultStorageCacheBytes - 1 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.error?.code, "E_LIMIT");
  assert.equal(reads, 0);
});
