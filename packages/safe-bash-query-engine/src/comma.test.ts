import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits } from "./limits.js";
import { isNumber, numberValue } from "./numbers.js";
import { parse } from "./parser.js";

test("flat comma sequences stream in order within the exact work budget", async () => {
  const count = 16_384;
  const source = Array.from({ length: count }, (_, i) => i).join(",");
  const ast = parse(source, new Map(), new Budget(resolveJqLimits(), new AbortController().signal));
  const budget = new Budget(resolveJqLimits({ maxSteps: 2 * count - 1 }), new AbortController().signal);
  const interpreter = new Interpreter(budget, new Map());
  let index = 0;
  for await (const value of interpreter.run(ast, null)) {
    assert.ok(isNumber(value));
    assert.equal(numberValue(value), index++);
  }
  assert.equal(index, count);
  assert.equal(budget.currentSteps, 2 * count - 1);
});

test("comma traversal charges branches before evaluating leaves", async () => {
  const ast = parse('"a","b","c","d"', new Map(), new Budget(resolveJqLimits(), new AbortController().signal));
  const budget = new Budget(resolveJqLimits({ maxSteps: 4 }), new AbortController().signal);
  const stream = new Interpreter(budget, new Map()).run(ast, null);
  assert.deepEqual(await stream.next(), { value: "a", done: false });
  assert.equal(budget.currentSteps, 4);
  await assert.rejects(stream.next(), /maxSteps limit exceeded/);
});

test("comma branches preserve input, grouping, and multiple outputs", async () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  const ast = parse("(. + 1, empty), (range(0;2), .)", new Map(), budget);
  const values = [];
  for await (const value of new Interpreter(budget, new Map()).run(ast, 7)) values.push(isNumber(value) ? numberValue(value) : value);
  assert.deepEqual(values, [8, 0, 1, 7]);
});

test("comma output remains lazy before errors and consumer return", async () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  const ast = parse('"a", ("b", error("stop"))', new Map(), budget);
  const interpreter = new Interpreter(budget, new Map());
  const stream = interpreter.run(ast, null);
  assert.deepEqual(await stream.next(), { value: "a", done: false });
  assert.deepEqual(await stream.next(), { value: "b", done: false });
  await assert.rejects(stream.next(), /stop/);
  const stopped = interpreter.run(ast, null);
  assert.deepEqual(await stopped.next(), { value: "a", done: false });
  assert.deepEqual(await stopped.return(undefined), { value: undefined, done: true });
});

test("comma traversal preserves cancellation between outputs", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const stream = new Interpreter(budget, new Map()).run(parse('"a","b","c"', new Map(), budget), null);
  assert.deepEqual(await stream.next(), { value: "a", done: false });
  const reason = new Error("cancel comma");
  controller.abort(reason);
  await assert.rejects(stream.next(), error => error === reason);
});
