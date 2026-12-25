import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, JqLimitError, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";
import { equal } from "./values.js";

// Recorded jq 1.7 expectations; the nan regression also matches jq 1.8.2.
// No reference process runs in tests.
for (const [filter, expected] of [
  ["[range(3)] | .[nan]", null],
  ["[] | .[nan]", null],
  ["null | .[nan]", null],
  ["[0,1,2] | [.[nan], .[0], .[-1], .[1.5], .[9]]", [null, 0, 2, 1, null]],
  ['{} | try .[nan] catch .', "Cannot index object with number"],
  ['[] | try .[true] catch .', "Cannot index array with boolean"],
] satisfies [string, Json][]) {
  test(`scalar nan index: ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const results: Json[] = [];
    for await (const value of new Interpreter(budget, new Map()).run(parse(filter, new Map(), budget), null)) results.push(value);
    assert.ok(equal(results, [expected], budget));
  });
}

test("nan indexing retains the step budget", async () => {
  const budget = new Budget(resolveJqLimits({ maxSteps: 100 }), new AbortController().signal);
  const ast = parse('try (range(1000) | [0][nan]) catch "caught"', new Map(), budget);
  await assert.rejects(async () => {
    for await (const value of new Interpreter(budget, new Map()).run(ast, null)) assert.equal(value, null);
  }, JqLimitError);
});

test("nan indexing respects cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const ast = parse("[0][nan]", new Map(), budget);
  const reason = new Error("cancel index");
  controller.abort(reason);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, null).next(), reason);
});
