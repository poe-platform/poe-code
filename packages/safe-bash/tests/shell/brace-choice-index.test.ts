import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { expandBraces } from "../../src/shell/brace-expansion.js";
import type { Word } from "../../src/shell/parser.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";

function budgetFor(context: TestContext): Budget {
  const budget = new Budget({ ...defaultLimits, maxExpansionBytes: 4 * 1024 * 1024 });
  context.after(() => { budget.close(); budget.values.close(); });
  return budget;
}

function wordFor(value: string): Word {
  return { offset: 0, parts: [{ kind: "text", value, quoted: false }] };
}

for (const kind of ["flat", "uniform", "uneven"] as const) {
  test(`brace choices avoid scanning preceding ${kind} alternatives`, async context => {
    const counts: number[] = [];
    for (const size of [128, 256]) {
      const budget = budgetFor(context);
      let checkpoints = 0;
      const checkpoint = budget.cpuCheckpoint.bind(budget);
      context.mock.method(budget, "cpuCheckpoint", () => { checkpoints++; checkpoint(); });
      const alternatives = Array.from({ length: size }, (_, index) =>
        kind === "uniform" || kind === "uneven" && index % 2 === 0 ? `v${index}{1..2}` : `v${index}`);
      const expected = Array.from({ length: size }, (_, index) =>
        kind === "uniform" || kind === "uneven" && index % 2 === 0 ? [`v${index}1`, `v${index}2`] : [`v${index}`]).flat();
      const actual: string[] = [];
      for await (const word of expandBraces(wordFor(`{${alternatives.join(",")}}`), budget, budget.signal)) {
        actual.push(word.parts.map(part => part.kind === "text" ? part.value : "").join(""));
      }
      assert.deepEqual(actual, expected);
      assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
      counts.push(checkpoints);
    }
    assert.ok(counts[1]! < counts[0]! * 2.5, `doubling alternatives took ${counts[0]} → ${counts[1]} checkpoints`);
  });
}

test("indexed choices preserve nested product order and empty alternatives", async context => {
  const budget = budgetFor(context);
  const actual: string[] = [];
  for await (const word of expandBraces(wordFor("{,{a,b},}{1,2}"), budget, budget.signal)) {
    actual.push(word.parts.map(part => part.kind === "text" ? part.value : "").join(""));
  }
  assert.deepEqual(actual, ["1", "2", "a1", "a2", "b1", "b2", "1", "2"]);
  assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
});

test("indexed choice traversal remains cancellable after materialization starts", async context => {
  const budget = budgetFor(context);
  const iterator = expandBraces(wordFor("{a,{1..256},z}"), budget, budget.signal);
  assert.equal((await iterator.next()).done, false);
  const reason = Object.freeze({ cancelled: "brace choice traversal" });
  registerYieldCheckpoint(budget.signal, () => budget.controller.abort(reason));
  await assert.rejects(async () => { for await (const ignoredWord of iterator) { /* Continue until the next yield checkpoint. */ } }, error => error === reason);
  assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
});
