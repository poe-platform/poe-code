import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";

// Recorded jq 1.8.2 results; no reference executable is used by these tests.
for (const [filter, input, expected] of [
  ["[first(empty), last(empty), nth(5; empty)]", null, [[]]],
  ["last(empty)", null, []],
  ["last(.[])", [], []],
  ["last(.[] | select(. > 5))", [1, 2], []],
  ["last(.[])", [1, null], [null]],
  ["last(.[])", [1, false], [false]],
  ["last(.[])", [1, 0], [0]],
  ["last(.[])", [1, 2, 3], [3]],
  ["last", [], [null]],
  ["last", null, [null]],
  ["last", [1, 2, 3], [3]],
] satisfies [string, Json, Json[]][]) {
  test(`${filter} on ${JSON.stringify(input)}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const results: Json[] = [];
    for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) results.push(value);
    assert.deepEqual(results, expected);
  });
}

test("last(filter) retains step limits and cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits({ maxSteps: 100 }), controller.signal);
  const interpreter = new Interpreter(budget, new Map());
  const filter = parse("last(range(1000) | empty)", new Map(), budget);
  await assert.rejects(interpreter.run(filter, null).next(), { message: "maxSteps limit exceeded" });
  const reason = new Error("cancelled");
  controller.abort(reason);
  await assert.rejects(interpreter.run(filter, null).next(), reason);
});
