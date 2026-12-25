import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { parse } from "./parser.js";
import { Budget, resolveJqLimits } from "./limits.js";

test("limit rejects negative counts before evaluating the stream", async () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  const ast = parse("try limit(-1; error) catch .", new Map(), budget);
  const output = [];
  for await (const value of new Interpreter(budget, new Map()).run(ast, null)) output.push(value);
  assert.deepEqual(output, ["limit doesn't support negative count"]);
});
