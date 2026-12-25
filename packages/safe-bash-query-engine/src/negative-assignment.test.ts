import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";
import { equal } from "./values.js";

// Recorded jq 1.8.2 jq.test:213 and jq.test:217, with a valid relative index.
for (const [filter, input, expected] of [
  ["try (.foo[-1] = 0) catch .", null, "Out of bounds negative array index"],
  ["try (.foo[-2] = 0) catch .", null, "Out of bounds negative array index"],
  ["try (.foo[-1] = 0) catch .", { foo: [1] }, { foo: [0] }],
] satisfies [string, Json, Json][]) {
  test(`${filter} on ${JSON.stringify(input)}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const results: Json[] = [];
    for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) results.push(value);
    assert.ok(equal(results, [expected], budget), JSON.stringify(results));
  });
}
