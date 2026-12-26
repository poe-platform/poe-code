import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";
import { stringify } from "./input.js";

for (const size of [512, 2048]) {
  for (const [filter, selected] of [
    ["del(.[])", false],
    [".[] |= empty", false],
    ["del(.[] | select(. % 2 == 1))", true],
  ] as const) {
    test(`${filter} batches ${size} array deletions within a bounded work budget`, async () => {
      // Allows path enumeration and sorting, but not a shrinking-array copy per deletion.
      const budget = new Budget(resolveJqLimits({ maxSteps: 100 * size }), new AbortController().signal);
      const interpreter = new Interpreter(budget, new Map());
      const input = Array.from({ length: size }, (_, index) => index);
      const original = [...input];
      const results: Json[] = [];
      for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) results.push(value);
      assert.deepEqual(results, [selected ? original.filter(value => value % 2 === 0) : []]);
      assert.deepEqual(input, original);
    });
  }
}

for (const [filter, input, expected] of [
  ["del(.[3], .[1], .[3], .[-1])", [0, 1, 2, 3, 4], [0, 2]],
  ["del(.[1:3], .[2:4])", [0, 1, 2, 3, 4], [0, 4]],
  ["del(.a[], .a[1], .b[0], .b[2])", { a: [0, 1, 2], b: [3, 4, 5] }, { a: [], b: [4] }],
  ["del(.[0][1], .[0], .[1][0], .[1][2])", [[0, 1, 2], [3, 4, 5]], [[4]]],
  ["del(.[1:4][1], .[0], .[4])", [0, 1, 2, 3, 4, 5], [1, 3, 4]],
  ["del(.[1:4][0], .[1:4][2])", [0, 1, 2, 3, 4, 5], [0, 2, 4, 5]],
  [".[] |= if . % 2 == 1 then empty else . + 10 end", [0, 1, 2, 3, 4], [10, 12, 14]],
  ["(.[1], .[3], .) |= if type == \"array\" then .[:2] else empty end", [0, 1, 2, 3, 4], [0]],
  [". as $old | del(.[]) | [$old, .]", [0, 1, 2], [[0, 1, 2], []]],
  [". as $old | setpath([1]; 9) | [$old, .]", [0, 1, 2], [[0, 1, 2], [0, 9, 2]]],
  [". as $old | .[1] = 9 | [$old, .]", [0, 1, 2], [[0, 1, 2], [0, 9, 2]]],
] satisfies [string, Json, Json][]) {
  test(`bulk deletion preserves path and alias semantics: ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const original = structuredClone(input);
    const results: Json[] = [];
    for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) {
      results.push(JSON.parse(await stringify(value, budget)));
    }
    assert.deepEqual(results, [expected]);
    assert.deepEqual(input, original);
  });
}
