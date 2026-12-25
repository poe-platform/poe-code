import assert from "node:assert/strict";
import { test } from "node:test";
import cases from "./nan-assignment-cases.json" with { type: "json" };
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";
import { stringify } from "./input.js";

for (const { filter, stdout } of cases) {
  test(`NaN array assignment: ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    let output = "";
    for await (const value of new Interpreter(budget, new Map()).run(ast, null)) {
      output += await stringify(value, budget) + "\n";
    }
    assert.equal(output, stdout);
  });
}
