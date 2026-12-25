import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";

// Recorded jq 1.8.2 results for input [1,2].
for (const [filter, expected] of [
  ['[foreach .[] / .[] as $i (0; . + $i)]', [1, 3, 3.5, 4.5]],
  ['[reduce .[] / .[] as $i (0; . + $i)]', [4.5]],
  ['[foreach .[] + .[] * 2 as $i (0; . + $i)]', [3, 7, 12, 18]],
  ['[foreach .[] // 0 as $i (0; . + $i)]', [1, 3]],
  ['[foreach (.[] | . + 1) as $i (0; . + $i)]', [2, 5]],
  ['[foreach .[] / (.[] as $x | $x) as $i (0; . + $i)]', [1, 3, 3.5, 4.5]],
  ['[reduce .[] + 1 as $i (0; . + $i) * 2]', [10]],
  ['[foreach reduce .[] / .[] as $j (0; . + $j) as $i (1; . * $i)]', [4.5]],
] as const) {
  test(`fold source: ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    assert.deepEqual(await interpreter.collect(parse(filter, new Map(), budget), [1, 2]), [expected]);
  });
}

for (const source of ['.[] | . + 1', '.[], 3']) {
  test(`fold source requires parentheses around ${source}`, () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    assert.throws(() => parse(`[foreach ${source} as $i (0; . + $i)]`, new Map(), budget), /expected 'as'/);
  });
}
