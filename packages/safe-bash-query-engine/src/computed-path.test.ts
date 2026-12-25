import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, JqLimitError, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";

// Recorded jq 1.8.2 cases 1123–1135, 1290, 1294, and 1302, plus valid-path controls.
const cases: [string, Json, Json][] = [
  ["try path(.a | map(select(.b == 0))) catch .", {"a": [{"b": 0}]}, "Invalid path expression with result [{\"b\":0}]"],
  ["try path(.a | map(select(.b == 0)) | .[0]) catch .", {"a": [{"b": 0}]}, "Invalid path expression near attempt to access element 0 of [{\"b\":0}]"],
  ["try path(.a | map(select(.b == 0)) | .c) catch .", {"a": [{"b": 0}]}, "Invalid path expression near attempt to access element \"c\" of [{\"b\":0}]"],
  ["try path(.a | map(select(.b == 0)) | .[]) catch .", {"a": [{"b": 0}]}, "Invalid path expression near attempt to iterate through [{\"b\":0}]"],
  ["try ((map(select(.a == 1))[].b) = 10) catch .", [{"a": 0}, {"a": 1}], "Invalid path expression near attempt to iterate through [{\"a\":1}]"],
  ["try ((map(select(.a == 1))[].a) |= .+1) catch .", [{"a": 0}, {"a": 1}], "Invalid path expression near attempt to iterate through [{\"a\":1}]"],
  ["try (def x: reverse; x=10) catch .", [0, 1, 2], "Invalid path expression with result [2,1,0]"],
  ["path(.a[] | select(.b == 0) | .b)", {"a": [{"b": 0}]}, ["a", 0, "b"]],
  ["(.a[] | select(.b == 0) | .b) |= .+1", {"a": [{"b": 0}]}, {"a": [{"b": 1}]}],
];

for (const [filter, input, expected] of cases) {
  test(`computed path: ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const values: Json[] = [];
    for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) values.push(value);
    assert.deepEqual(values, [expected]);
  });
}

test("computed paths cannot suppress execution limits or cancellation", async () => {
  for (const aborted of [false, true]) {
    const controller = new AbortController();
    const budget = new Budget(resolveJqLimits({ maxSteps: 100 }), controller.signal);
    const ast = parse("try path([range(1000)]) catch .", new Map(), budget);
    if (aborted) controller.abort();
    const interpreter = new Interpreter(budget, new Map());
    await assert.rejects(async () => {
      for await (const value of interpreter.run(ast, null)) assert.fail(`unexpected result: ${JSON.stringify(value)}`);
    }, aborted ? /abort/iu : JqLimitError);
  }
});
