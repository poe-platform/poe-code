import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";

// Recorded jq 1.8.2 expectations; no native reference runs in tests.
for (const [filter, expected] of [
  ["del(.[nan])", [1, 2, 3]],
  ["del(.[nan], .[nan])", [1, 2, 3]],
  ["del(.[nan], .[0], .[nan])", [2, 3]],
  ["del(.[1], .[nan], .[1])", [1, 3]],
  ["del(.[-1], .[nan], .[0])", [2]],
  ["del(.[1])", [1, 3]],
  [".[nan] |= empty", [1, 2, 3]],
  ["[.] | del(.[0][nan])", [[1, 2, 3]]],
  ["del(.[nan].missing)", [1, 2, 3]],
] satisfies [string, Json][]) {
  test(filter, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const input = [1, 2, 3];
    const results: Json[] = [];
    for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) results.push(value);
    assert.deepEqual(results, [expected]);
    assert.deepEqual(input, [1, 2, 3]);
  });
}

test("NaN deletions preserve step limits", async () => {
  const budget = new Budget(resolveJqLimits({ maxSteps: 200 }), new AbortController().signal);
  const interpreter = new Interpreter(budget, new Map());
  await assert.rejects(async () => {
    for await (const value of interpreter.run(parse("del(.[repeat(nan)])", new Map(), budget), [1, 2, 3])) void value;
  }, { message: "maxSteps limit exceeded" });
});

for (const filter of [".[nan] = 7", ".[nan] |= 7"]) {
  test(`${filter} still rejects assignment`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    await assert.rejects(async () => {
      for await (const value of interpreter.run(parse(filter, new Map(), budget), [1, 2, 3])) void value;
    }, { exitCode: 5 });
  });
}
