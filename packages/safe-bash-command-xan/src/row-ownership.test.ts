import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { queryObjects } from "node:v8";
import { toByteSource } from "safe-bash-contracts";
import { Budget } from "./budget.js";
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
