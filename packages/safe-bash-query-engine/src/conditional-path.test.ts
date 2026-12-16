import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, JqError, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";
import { equal } from "./values.js";

// Recorded with jq 1.7; reference commands are not run by the tests.
for (const [filter, input, expected] of [
  ['(if .a then .b else .c end) = 1', { a: true, b: 2, c: 3 }, { a: true, b: 1, c: 3 }],
  ['(if .a then .b else .c end) = 1', { a: false, b: 2, c: 3 }, { a: false, b: 2, c: 1 }],
  ['(if .a then .b else .c end) |= . + 1', { a: null, b: 2, c: 3 }, { a: null, b: 2, c: 4 }],
  ['(if (true,false) then .b else .c end) += 1', { b: 2, c: 3 }, { b: 3, c: 4 }],
  ['(if empty then .b else .c end) = 1', { b: 2 }, { b: 2 }],
  ['(if true then .b else 7 end) = 1', { b: 2 }, { b: 1 }],
  ['(.[] | if .a then .b else .c end) |= empty', [{ a: true, b: 2 }, { c: 3 }], [{ a: true }, {}]],
  ['[path(if .a then .b else .c end)]', { a: true }, [["b"]]],
  ['(try .b) = 1', { b: 2 }, { b: 1 }],
  ['(try .a.x) = 1', { a: true }, { a: true }],
  ['(try (.b, .a.x) catch empty) = 1', { a: true, b: 2 }, { a: true, b: 1 }],
  ['(try .a.x catch select(false)) = 1', { a: true }, { a: true }],
  ['(.b, .c) += 1', { b: 2, c: 3 }, { b: 3, c: 4 }],
  ['(.a.x?) = 1', { a: true }, { a: true }],
] satisfies [string, Json, Json][]) {
  test(filter + " on " + JSON.stringify(input), async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const original = structuredClone(input);
    const results: Json[] = [];
    for await (const value of interpreter.run(parse(filter, new Map(), budget), input)) results.push(value);
    assert.ok(equal(results, [expected], budget), JSON.stringify(results));
    assert.deepEqual(input, original);
  });
}

for (const filter of ['(try .a.x catch .) = 1', '(if false then .b else 7 end) = 1']) {
  test(`${filter} rejects values that are not input paths`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const ast = parse(filter, new Map(), budget);
    await assert.rejects(async () => {
      for await (const value of interpreter.run(ast, { a: true })) void value;
    }, { exitCode: 5 });
  });
}

for (const filter of ['(if repeat(true) then .a else .b end) = 1', '(try (if repeat(true) then .a else .b end) catch empty) = 1']) {
  test(`${filter} preserves step limits`, async () => {
    const budget = new Budget(resolveJqLimits({ maxSteps: 200 }), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    const ast = parse(filter, new Map(), budget);
    await assert.rejects(async () => {
      for await (const value of interpreter.run(ast, {})) void value;
    }, { message: "maxSteps limit exceeded" });
  });
}

test("try paths preserve cancellation even when its reason is a catchable jq error", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const interpreter = new Interpreter(budget, new Map());
  const paths = interpreter.paths(parse("try .[] catch empty", new Map(), budget), [1, 2]);
  assert.deepEqual(await paths.next(), { value: [0], done: false });
  const reason = new JqError("cancelled");
  controller.abort(reason);
  await assert.rejects(paths.next(), error => error === reason);
});
