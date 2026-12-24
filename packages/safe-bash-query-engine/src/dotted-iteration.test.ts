import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";

// jq 1.8.2 jq.test:200; reference executables are not used by these tests.
test("dotted iteration matches the recorded jq corpus result", async () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  const ast = parse("map(try .a[] catch ., try .a.[] catch ., .a[]?, .a.[]?)", new Map(), budget);
  const results: Json[] = [];
  for await (const value of new Interpreter(budget, new Map()).run(ast, [{ a: [1, 2] }, { a: 123 }])) results.push(value);
  assert.deepEqual(results, [[1, 2, 1, 2, 1, 2, 1, 2, "Cannot iterate over number (123)", "Cannot iterate over number (123)"]]);
});

for (const filter of [".a[]", ".a.[]", ".a[]?", ".a.[]?"]) {
  test(`${filter} iterates arrays and objects and preserves optional errors`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    const interpreter = new Interpreter(budget, new Map());
    for (const a of [[1, 2], { x: 1, y: 2 }]) {
      const results: Json[] = [];
      for await (const value of interpreter.run(ast, { a })) results.push(value);
      assert.deepEqual(results, [1, 2]);
    }
    if (filter.endsWith("?")) assert.deepEqual(await interpreter.run(ast, { a: 123 }).next(), { done: true, value: undefined });
    else await assert.rejects(interpreter.run(ast, { a: 123 }).next(), { message: "Cannot iterate over number (123)" });
  });
}
