import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, JqError, JqLimitError, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";
import { equal } from "./values.js";

// Recorded jq 1.8.2 jq.test:1258, plus focused path composition cases.
for (const [filter, input, expected] of [
  ['[.[] | try (getpath(["a",0,"b"]) |= 5) catch .]',
    [null, {b:0}, {a:0}, {a:null}, {a:[0,1]}, {a:{b:1}}, {a:[{}]}, {a:[{c:3}]}],
    [{a:[{b:5}]}, {b:0,a:[{b:5}]}, "Cannot index number with number (0)",
      {a:[{b:5}]}, 'Cannot index number with string ("b")', "Cannot index object with number (0)",
      {a:[{b:5}]}, {a:[{c:3,b:5}]}]],
  ['getpath(["a",0,"b"]) |= . + 3', {a:[{b:2}]}, {a:[{b:5}]}],
  ['getpath(["a"]) | getpath([0,"b"]) |= 5', {a:[{b:2}]}, [{b:5}]],
  ['(getpath(["a"]) | getpath([0,"b"])) = 5', {a:[{b:2}]}, {a:[{b:5}]}],
  ['getpath([0],[1]) += 1', [1,2], [2,3]],
  ['getpath([.key]) = 5', {key:"a",a:2}, {key:"a",a:5}],
  ['getpath([-1]) = 5', [1,2], [1,5]],
  ['getpath(["a",0,"b"]) = 5', null, {a:[{b:5}]}],
  ['getpath([]) |= . + 3', 2, 5],
  ['getpath([0],[2]) |= empty', [1,2,3,4], [2,4]],
  ['path(getpath([1]))', [1,2], [1]],
  ['del(getpath([0]))', [1,2], [2]],
  ['getpath([{start:1,end:3},-1]) |= . + 10', [0,1,2,3], [0,1,12,3]],
  ['try (getpath("a") |= 5) catch .', {}, 'Path must be specified as an array'],
] satisfies [string, Json, Json][]) {
  test(`${filter} on ${JSON.stringify(input)}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const original = structuredClone(input);
    const results: Json[] = [];
    for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) results.push(value);
    assert.ok(equal(results, [expected], budget), JSON.stringify(results));
    assert.deepEqual(input, original);
  });
}

for (const [filter, limits] of [
  ['try (getpath(repeat([0])) |= 1) catch empty', {maxSteps:200}],
  ['try (getpath([0],[1],[2]) |= 1) catch empty', {maxCollectionSize:2}],
  ['try (getpath([20]) |= 1) catch empty', {maxCollectionSize:4}],
  ['try (getpath(["a","b","c"]) |= 1) catch empty', {maxDepth:2}],
] as const) {
  test(`${filter} preserves ${JSON.stringify(limits)}`, async () => {
    const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const ast = parse(filter, new Map(), budget);
    await assert.rejects(interpreter.run(ast, null).next(), JqLimitError);
  });
}

test("getpath paths preserve cancellation through try", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const interpreter = new Interpreter(budget, new Map());
  const paths = interpreter.paths(parse("try getpath([0],[1]) catch empty", new Map(), budget), [1,2]);
  assert.deepEqual(await paths.next(), {value:[0],done:false});
  const reason = new JqError("cancelled");
  controller.abort(reason);
  await assert.rejects(paths.next(), error => error === reason);
});
