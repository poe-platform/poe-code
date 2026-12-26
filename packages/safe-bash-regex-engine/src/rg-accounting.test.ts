import assert from "node:assert/strict";
import test from "node:test";
import { EreLedger } from "./ere/limits.js";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";

for (const maxAllocationUnits of [Infinity, 1_000_000]) {
  test(`rg buffer checks avoid per-state usage snapshots with allocation limit ${maxAllocationUnits}`, async context => {
    const usage = context.mock.getter(EreLedger.prototype, "usage");
    const executor = new RegexExecutor(createBoundedRegexProvider({ maxAllocationUnits }));
    const session = executor.open(new AbortController().signal);
    context.after(async () => { await session.close(); await executor.close(); });

    for (const count of [10, 100]) {
      usage.mock.resetCalls();
      const rows = Array.from({ length: count }, (_, index) => ({
        bytes: new TextEncoder().encode(String(index).padStart(6, "0") + " "
          + (index % 10 === 0 ? "needle alpha beta" : "ordinary record")),
        all: false, terminated: true,
      }));
      const results = await session.run({
        kind: "rg", patterns: ["[0-9]{6} needle"], fixed: false, case: "sensitive",
        whole: false, word: false, nullData: false,
      }, rows);
      assert.deepEqual(results, rows.map((_, index) => index % 10 === 0 ? [{ start: 0, end: 13 }] : []));
      assert.ok(usage.mock.callCount() <= 3, `created ${usage.mock.callCount()} usage snapshots for ${count} rows`);
    }
  });
}

test("allocation allowance stays live while public usage snapshots stay frozen", () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity }, { allocationUnits: 100 });
  const before = ledger.usage;
  assert.equal(ledger.remainingAllocationUnits, 100);
  ledger.charge("allocationUnits", 30);
  ledger.charge("work", 7);
  ledger.charge("states", 2);
  assert.equal(ledger.remainingAllocationUnits, 70);
  const after = ledger.usage;
  assert.deepEqual(after, { ...before, allocationUnits: 30, work: 7, states: 2 });
  assert.equal(Object.isFrozen(before), true);
  assert.equal(Object.isFrozen(after), true);
  assert.equal(before.allocationUnits, 0);
  ledger.charge("allocationUnits", 70);
  assert.equal(ledger.remainingAllocationUnits, 0);
  assert.throws(() => ledger.charge("allocationUnits", 1), /allocationUnits/);
  assert.equal(ledger.remainingAllocationUnits, 0);
  assert.equal(after.allocationUnits, 30);

  ledger.resetWithLimits(Object.freeze({ ...ledger.limits, allocationUnits: Infinity }));
  ledger.charge("allocationUnits", 100);
  assert.equal(ledger.remainingAllocationUnits, Infinity);
  ledger.resetWithLimits(Object.freeze({ ...ledger.limits, allocationUnits: 20 }));
  assert.equal(ledger.remainingAllocationUnits, 20);
  assert.equal(ledger.usage.allocationUnits, 0);
});
