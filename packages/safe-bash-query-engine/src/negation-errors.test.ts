import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";
import { describe } from "./values.js";

// Recorded jq 1.8.2 expectations, including jq.test:1481, 1997 and 2005.
for (const [filter, expected] of [
  ['"foo" | try -.? catch .', ['string ("foo") cannot be negated']],
  ['"very-long-long-long-long-string" | try -. catch .', ['string ("very-long-long-long-long...") cannot be negated']],
  ['"x" * range(0; 12; 2) + "☆" * 8 | try -. catch .', [
    'string ("☆☆☆☆☆☆☆☆") cannot be negated',
    'string ("xx☆☆☆☆☆☆☆☆") cannot be negated',
    'string ("xxxx☆☆☆☆☆☆...") cannot be negated',
    'string ("xxxxxx☆☆☆☆☆☆...") cannot be negated',
    'string ("xxxxxxxx☆☆☆☆☆...") cannot be negated',
    'string ("xxxxxxxxxx☆☆☆☆...") cannot be negated',
  ]],
  ['"a" * 27 | try -. catch .', ['string ("aaaaaaaaaaaaaaaaaaaaaaaaaaa") cannot be negated']],
  ['"a" * 28 | try -. catch .', ['string ("aaaaaaaaaaaaaaaaaaaaaaaa...") cannot be negated']],
  ['"😀" * 8 | try -. catch .', ['string ("😀😀😀😀😀😀...") cannot be negated']],
  ['"\\n" * 16 | try -. catch .', ['string ("\\n\\n\\n\\n\\n\\n\\n\\n\\n\\n\\n\\n...") cannot be negated']],
  ['(null, true, false, [], {}) | try -. catch .', [
    'null (null) cannot be negated', 'boolean (true) cannot be negated',
    'boolean (false) cannot be negated', 'array ([]) cannot be negated', 'object ({}) cannot be negated',
  ]],
  ['[range(20)] | try -. catch .', ['array ([0,1,2,3,4,5,6,7,8,9,10,1...]) cannot be negated']],
  ['{a: "x" * 40} | try -. catch .', ['object ({"a":"xxxxxxxxxxxxxxxxxxx...}) cannot be negated']],
  ['(2, -3, 1.5) | try -. catch .', [-2, 3, -1.5]],
  ['["foo" | (-.)?]', [[]]],
] as const) {
  test(`unary negation: ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      const output = [];
      for await (const value of session.run(null)) output.push(await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 1000, limitName: "maxValueBytes" }));
      assert.deepEqual(output, expected.map(value => JSON.stringify(value)));
    } finally { await session.close(); }
  });
}

test("typed descriptions retain a bounded prefix and honor budgets and cancellation", () => {
  const controller = new AbortController();
  const input = "x".repeat(100_000);
  assert.equal(describe(input, new Budget(resolveJqLimits({ maxSteps: 256 }), controller.signal)), 'string ("xxxxxxxxxxxxxxxxxxxxxxxx...")');
  assert.throws(() => describe(input, new Budget(resolveJqLimits({ maxSteps: 1 }), controller.signal)), JqLimitError);
  const reason = new Error("cancel description");
  controller.abort(reason);
  assert.throws(() => describe(input, new Budget(resolveJqLimits(), controller.signal)), reason);
});
