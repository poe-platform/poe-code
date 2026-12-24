import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { getOrParseEvalUnit } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

beforeEach(context => {
  assert.ok("mock" in context);
  let seed = 1;
  context.mock.method(Math, "random", () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  });
});

test("cyclic eval batches retain most syntax at cache capacity plus one", context => {
  const sources = Array.from({ length: 513 }, (_, index) => `result=${index}; if ((0)); then : skipped; fi`);
  const entries = sources.map(source => getOrParseEvalUnit(source, false, new ParseBudget()));
  let hits = 0;
  for (let pass = 0; pass < 9; pass++) {
    let passHits = 0;
    for (const [index, source] of sources.entries()) {
      const budget = new ParseBudget();
      const entry = getOrParseEvalUnit(source, false, budget);
      assert.equal(budget.admittedUnits, entry.unitsCharged);
      if (entry === entries[index]) passHits++;
      entries[index] = entry;
    }
    assert.ok(passHits <= 512, `retained ${passHits} entries beyond the cache bound`);
    hits += passHits;
  }
  context.diagnostic(`reused ${hits} of ${sources.length * 9} eval units`);
  assert.ok(hits > sources.length * 9 * 0.95, `reused ${hits} of ${sources.length * 9} eval units`);
});

for (const bound of ["syntax units", "source bytes"]) {
  test(`cyclic eval batches retain most syntax just over the ${bound} bound`, context => {
    const source = (index: number) => (`bounded_scan=${String(index).padStart(4, "0")}; if ((0)); then : ${"x ".repeat(bound === "syntax units" ? 900 : 1)}; fi`)
      .padEnd(bound === "source bytes" ? 65_536 : 0);
    const budget = new ParseBudget();
    const first = getOrParseEvalUnit(source(0), false, budget);
    const keyBytes = (`0:0:${budget.maxSyntaxDepth}:` + source(0)).length * 2;
    const capacity = Math.min(512, Math.floor(131_072 / first.unitsCharged), Math.floor(1_048_576 / keyBytes));
    const sources = Array.from({ length: capacity + 1 }, (_, index) => source(index));
    const entries = sources.map(value => getOrParseEvalUnit(value, false, new ParseBudget()));
    let hits = 0;
    for (let pass = 0; pass < 12; pass++) {
      let passHits = 0;
      for (const [index, value] of sources.entries()) {
        const entry = getOrParseEvalUnit(value, false, new ParseBudget());
        if (entry === entries[index]) passHits++;
        entries[index] = entry;
      }
      assert.ok(passHits <= capacity, `retained ${passHits} entries beyond the ${bound} bound`);
      if (pass >= 3) hits += passHits;
    }
    context.diagnostic(`reused ${hits} of ${sources.length * 9} eval units at capacity ${capacity}`);
    assert.ok(hits > sources.length * 9 * 0.6, `reused ${hits} of ${sources.length * 9} eval units`);
  });
}

test("cyclic eval execution preserves the final assignment and diagnostics", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`for j in {1..3}; do for i in {1..513}; do eval "result=$i;" 'if ((0)); then : skipped; fi'; done; done; say "$result"`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "513\n", ""]);
});
