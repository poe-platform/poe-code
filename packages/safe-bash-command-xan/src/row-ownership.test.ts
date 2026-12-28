import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { queryObjects } from "node:v8";
import { toByteSource } from "safe-bash-contracts";
import { Budget, Bytes } from "./budget.js";
import { Scanner } from "./csv.js";
import { defaultLimits } from "./options.js";

test("a retained row does not retain its closed input scanner", async () => {
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const { row, scanner } = await (async () => {
    const input = new Scanner(toByteSource('plain,"a,b",\n'), 44, "sort", budget);
    const row = (await input.next())!;
    await input.close();
    return { row, scanner: new WeakRef(input) };
  })();
  try {
    // End the WeakRef keep-alive job, then request V8's full collection without
    // requiring a special --expose-gc test invocation.
    await setImmediate();
    queryObjects(Scanner);
    assert.ok(scanner.deref() === undefined, "row disposal must not retain parser state");
    assert.deepEqual(row.cells.map(cell => new TextDecoder().decode(cell.decoded.view())), ["plain", "a,b", ""]);
    assert.ok(budget.retained > 0);
  } finally {
    row.free();
    row.free();
  }
  assert.equal(budget.retained, 0);
});

for (const dialect of ["sort", "select"] as const) test(`row cells compact only for retained sort rows: ${dialect}`, async () => {
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const { row, assembly } = await (async () => {
    const input = new Scanner(toByteSource('a,b,c,d\nplain,"a,b",,last\n'), 44, dialect, budget);
    // Prime the buffered input so the observed row parses synchronously.
    (await input.next())!.free();
    let assembly: WeakRef<unknown[]> | undefined;
    const originalPush = Array.prototype.push;
    Array.prototype.push = function (this: unknown[], ...values: unknown[]) {
      const value = values[0];
      if (value && typeof value === "object" && "decoded" in value && value.decoded instanceof Bytes) {
        assembly = new WeakRef(this);
      }
      return originalPush.apply(this, values);
    };
    try {
      const pending = input.next();
      Array.prototype.push = originalPush;
      return { row: (await pending)!, assembly };
    } finally {
      Array.prototype.push = originalPush;
      await input.close();
    }
  })();
  const cells = row.cells;
  const free = row.free;
  try {
    assert.ok(assembly, "observe the parser's assembly array");
    await setImmediate();
    queryObjects(Scanner);
    if (dialect === "sort") assert.ok(assembly.deref() === undefined, "returned sort rows must not retain spare array capacity");
    else assert.equal(assembly.deref(), cells, "streaming rows must keep the existing cells array");
    assert.equal(row.width, 4);
    assert.deepEqual(cells.map(cell => new TextDecoder().decode(cell.decoded.view())), ["plain", "a,b", "", "last"]);
    assert.ok(budget.retained > 0);
  } finally {
    free();
    free();
  }
  assert.equal(row.cells, cells);
  assert.equal(cells.length, 0);
  assert.equal(budget.retained, 0);
});

test("count rows keep only width and row ownership across ragged input", async () => {
  const budget = new Budget({ ...defaultLimits, maxRetainedBytes: 32 }, new AbortController().signal);
  const input = new Scanner(toByteSource("a,b\nc\n"), 44, "count", budget);
  try {
    for (const [index, width] of [2, 1].entries()) {
      const row = (await input.next())!;
      assert.equal(row.width, width);
      assert.equal(row.number, index + 1);
      assert.deepEqual(row.cells, []);
      assert.equal(budget.retained, 32);
      const cells = row.cells;
      const free = row.free;
      free();
      free();
      assert.equal(row.cells, cells);
      assert.equal(budget.retained, 0);
    }
    assert.equal(await input.next(), undefined);
  } finally { await input.close(); }
});
