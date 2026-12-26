import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json, type JqLimits } from "./limits.js";
import { parse } from "./parser.js";
import { equal } from "./values.js";

async function run(filter: string, input: Json = null, limits: Partial<JqLimits> = {}) {
  const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
  const interpreter = new Interpreter(budget, new Map());
  const values: Json[] = [];
  for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) values.push(value);
  return { values, steps: budget.currentSteps, budget };
}

for (const [filter, input, expected] of [
  ['fromstream(tostream)', { a: [1, { b: [null, true] }, [], {}] }, [{ a: [1, { b: [null, true] }, [], {}] }]],
  ['fromstream(([[2],1], [[0],2], [[-1],3], [[1.9],4], [[2]]))', null, [[2,4,3]]],
  ['fromstream(([["__proto__", "x"],1], [["__proto__"]]))', null, [JSON.parse('{"__proto__":{"x":1}}') as Json]],
  ['fromstream(([[],.], [[0],.], [[0,0],9], [[0]], [[],.]))', [1,2], [[1,2], [[9,2]], [1,2]]],
  ['fromstream(([["a"],.], [["b"],.], [["a","x",0],9], [["b"]]))', { x: [1] }, [{ a: { x: [9] }, b: { x: [1] } }]],
  ['fromstream(([[0],0], [[1],1], [[2],2], [[{start:1,end:2}],[8,9]], [[0]]))', null, [[0,8,9,2]]],
  ['fromstream(([[0,"x"],1], [[{start:0,end:1},0,"x"],2], [[0]]))', null, [[{ x: 2 }]]],
  ['fromstream((null, 1, [], [[0],1]))', null, []],
  ['fromstream(([["a"],1], [["a"]], [[],2], [[0],3], [[0]]))', null, [{ a: 1 }, 2, [3]]],
  ['first(fromstream(([[],1],error("unreachable"))))', null, [1]],
  ['. as $original | [setpath([0];9), .[1] = 8, $original]', [1,2], [[[9,2],[1,8],[1,2]]]],
] satisfies [string, Json, Json[]][]) {
  test(filter, async () => {
    const original = structuredClone(input);
    const result = await run(filter, input);
    assert.ok(equal(result.values, expected, result.budget));
    assert.deepEqual(input, original);
  });
}

test("fromstream array reconstruction work grows linearly with leaf events", async () => {
  const counts: number[] = [];
  for (const size of [128, 512, 2048]) {
    const result = await run('fromstream((range(0;.) | [[.],.]), [[.-1]])', size);
    assert.ok(equal(result.values, [Array.from({ length: size }, (_, index) => index)], result.budget));
    counts.push(result.steps);
  }
  for (let index = 1; index < counts.length; index++) {
    assert.ok(counts[index]! < counts[index - 1]! * 5, `work counts: ${counts.join(", ")}`);
  }
});

for (const [filter, limits, error] of [
  ['fromstream(([[100],1], [[100]]))?', { maxCollectionSize: 10 }, "maxCollectionSize"],
  ['fromstream(([[0],"abcdefgh"], [[1],"abcdefgh"], [[1]]))?', { maxValueBytes: 20 }, "maxValueBytes"],
  ['fromstream(([[0],1], [[1],2], [[2],3], [[2]]))?', { maxValueBytes: 6 }, "maxValueBytes"],
  ['fromstream(([[0],1], [[1,0,0,0],2], [[1]]))?', { maxDepth: 3 }, "maxDepth"],
  ['fromstream((range(0;100) | [[.],.]), [[99]])?', { maxSteps: 100 }, "maxSteps"],
] satisfies [string, Partial<JqLimits>, string][]) {
  test(`fromstream preserves ${error}: ${filter}`, async () => {
    await assert.rejects(run(filter, null, limits), new RegExp(error));
  });
}

test("fromstream stops reading events when its consumer stops", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const interpreter = new Interpreter(budget, new Map());
  const generator = interpreter.run(parse('fromstream(([[],1], [[],2]))', new Map(), budget), null);
  const first = await generator.next();
  assert.equal(first.done, false);
  assert.ok(equal(first.value!, 1, budget));
  controller.abort(new Error("cancel reconstruction"));
  await assert.rejects(generator.next(), /cancel reconstruction/u);
});
