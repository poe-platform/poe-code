import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson, stringify } from "./input.js";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";

// jq 1.8.2 expectations; no reference process runs in tests.
for (const [input, filter, expected] of [
  ['"abc"', "abs", '"abc"'],
  ['[null,false,true,"abc",[],[1],{}, {"a":-2}]', "map(abs)", '[null,false,true,"abc",[],[1],{},{"a":-2}]'],
  ["[-0,0,-10,-1.1]", "map(abs)", "[-0,0,10,1.1]"],
  ["[9007199254740993,18446744073709551617,1.2300,1e-999,1e999,-0.000]", "map(abs)", "[9007199254740993,18446744073709551617,1.2300,1E-999,1E+999,-0.000]"],
  ["[-1000000000000000002,-1.2300,-1e-999]", "map(abs)", "[1e+18,1.23,0]"],
  ["[-0,0,-10,-1.1]", "map(fabs)", "[0,0,10,1.1]"],
  ['"abc"', "fabs?", ""],
] as const) {
  test(`abs and fabs (jq 1.8.2): ${input} | ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    const output: string[] = [];
    for await (const value of new Interpreter(budget, new Map()).run(ast, parseJson(input, budget))) {
      output.push(await stringify(value, budget));
    }
    assert.equal(output.join("\n"), expected);
  });
}
