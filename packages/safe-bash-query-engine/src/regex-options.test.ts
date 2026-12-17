import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";

for (const [filter, expected] of [
  ['test("(?x:a b)")', [false]],
  ['test("a(?-x: b ) c"; "x")', [true]],
  ['capture("(?<value>a(?-x: b ) c)"; "x") | .value', ["a b c"]],
  ['scan("a(?-x: b ) c"; "x")', ["a b c"]],
  ['sub("a(?-x: b ) c"; "ok"; "x")', ["ok"]],
  ['splits("a(?-x: b ) c"; "x")', ["", ""]],
  ['test("a\\\\ b\\\\ c"; "x")', [true]],
] satisfies [string, Json[]][]) test(`jq scoped extended options: ${filter}`, async () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  const interpreter = new Interpreter(budget, new Map());
  const results: Json[] = [];
  for await (const value of interpreter.run(parse(filter, new Map(), budget), "a b c")) results.push(value);
  assert.deepEqual(results, expected);
});
