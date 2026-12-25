import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson, stringify } from "./input.js";
import { Interpreter } from "./interpreter.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";

// Recorded jq 1.8.2 expectations; no reference process runs in tests.
for (const [input, filter, expected] of [
  ["-1E+1000", "length | tojson", '"1E+1000"'],
  ["1E+1000", "length | tojson", '"1E+1000"'],
  ["-0.12345678901234567890123456789", "length | tojson", '"0.12345678901234567890123456789"'],
  ["0.12345678901234567890123456789", "length | tojson", '"0.12345678901234567890123456789"'],
  ["1E+1000", "tojson", '"1E+1000"'],
  ["-1E+1000", "tojson", '"-1E+1000"'],
  ["0.12345678901234567890123456789", "tojson", '"0.12345678901234567890123456789"'],
  ["-0.12345678901234567890123456789", "tojson", '"-0.12345678901234567890123456789"'],
  ["[-9007199254740993,1.2300,-1.2300,-1e-999,-0,-0.000]", "map(length)", "[9007199254740993,1.2300,1.2300,1E-999,0,0.000]"],
  ["-0.12345678901234567890123456789", ". as $n | [(length | length), $n]", "[0.12345678901234567890123456789,-0.12345678901234567890123456789]"],
  ["-0.12345678901234567890123456789", ". + 0 | length | tojson", '"0.12345678901234568"'],
  ['[null,"a😀",[],[1,2],{}, {"a":1,"b":2}]', "map(length)", "[0,2,0,2,0,2]"],
  ["true", "length?", ""],
  ["null", "-nan | length | tojson", '"null"'],
  ['"NaN"', "tonumber | -. | length | tojson", '"null"'],
] as const) {
  test(`length (jq 1.8.2): ${input} | ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    const output: string[] = [];
    for await (const value of new Interpreter(budget, new Map()).run(ast, parseJson(input, budget))) {
      output.push(await stringify(value, budget));
    }
    assert.equal(output.join("\n"), expected);
  });
}

test("length charges retained decimal work and stops on cancellation", async () => {
  const controller = new AbortController();
  const inputBudget = new Budget(resolveJqLimits(), controller.signal);
  const input = parseJson(`-0.${"1".repeat(512)}`, inputBudget);
  const budget = new Budget(resolveJqLimits({ maxSteps: 10 }), controller.signal);
  const ast = parse("length?", new Map(), budget);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, input).next(), JqLimitError);

  const values = new Interpreter(inputBudget, new Map()).run(parse("repeat(length)", new Map(), inputBudget), input);
  assert.equal((await values.next()).done, false);
  const reason = new Error("cancel length");
  controller.abort(reason);
  await assert.rejects(values.next(), reason);
});
