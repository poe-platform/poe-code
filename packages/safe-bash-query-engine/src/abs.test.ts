import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson, stringify } from "./input.js";
import { Interpreter } from "./interpreter.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";

// jq 1.8.2 expectations; no reference process runs in tests.
for (const [input, filter, expected] of [
  ['"abc"', "abs", '"abc"'],
  ['[null,false,true,"abc",[],[1],{}, {"a":-2}]', "map(abs)", '[null,false,true,"abc",[],[1],{},{"a":-2}]'],
  ["[-0,0,-10,-1.1]", "map(abs)", "[-0,0,10,1.1]"],
  ["[9007199254740993,18446744073709551617,1.2300,1e-999,1e999,-0.000]", "map(abs)", "[9007199254740993,18446744073709551617,1.2300,1E-999,1E+999,-0.000]"],
  ["[-1000000000000000002,-1.2300,-1e-999]", "map(abs)", "[1000000000000000002,1.2300,1E-999]"],
  ["-1E+1000", "abs | tojson", '"1E+1000"'],
  ["-0.12345678901234567890123456789", "abs | tojson", '"0.12345678901234567890123456789"'],
  ["1E+1000", "tojson", '"1E+1000"'],
  ["-1E+1000", "tojson", '"-1E+1000"'],
  ["0.12345678901234567890123456789", "tojson", '"0.12345678901234567890123456789"'],
  ["-0.12345678901234567890123456789", "tojson", '"-0.12345678901234567890123456789"'],
  ["-0.12345678901234567890123456789", ". as $n | [(abs | abs), $n]", "[0.12345678901234567890123456789,-0.12345678901234567890123456789]"],
  ["-0.12345678901234567890123456789", ". + 0 | abs | tojson", '"0.12345678901234568"'],
  ["[-0,0,-10,-1.1]", "map(fabs)", "[0,0,10,1.1]"],
  ['"abc"', "fabs?", ""],
  ['"NaN"', "tonumber | abs | tojson", '"null"'],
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

test("abs charges retained decimal work before emitting", async () => {
  const parseBudget = new Budget(resolveJqLimits(), new AbortController().signal);
  const ast = parse("abs?", new Map(), parseBudget);
  const input = parseJson(`-0.${"1".repeat(1024)}`, parseBudget);
  const budget = new Budget(resolveJqLimits({ maxSteps: 16 }), new AbortController().signal);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, input).next(), JqLimitError);
});

test("abs stops its input generator on cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const ast = parse("repeat(.) | abs", new Map(), budget);
  const input = parseJson("-0.12345678901234567890123456789", budget);
  const values = new Interpreter(budget, new Map()).run(ast, input);
  assert.equal(await stringify((await values.next()).value!, budget), "0.12345678901234567890123456789");
  const reason = new Error("cancel abs");
  controller.abort(reason);
  await assert.rejects(values.next(), reason);
});
