import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson, stringify } from "./input.js";
import { Interpreter } from "./interpreter.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";

// Recorded jq 1.8.2 decimal-enabled expectations; no reference process runs here.
for (const [input, filter, expected] of [
  ["13911860366432393", "-. | tojson", '"-13911860366432393"'],
  ["-0.12345678901234567890123456789", "-. | tojson", '"0.12345678901234567890123456789"'],
  ["null", "-1E+1000 | tojson", '"-1E+1000"'],
  ["null", "1E+1000 | tojson", '"1E+1000"'],
  ["13911860366432393", "tojson", '"13911860366432393"'],
  ["-13911860366432393", "tojson", '"-13911860366432393"'],
  ["0.12345678901234567890123456789", "tojson", '"0.12345678901234567890123456789"'],
  ["-0.12345678901234567890123456789", "tojson", '"-0.12345678901234567890123456789"'],
  ["-1E+1000", "tojson", '"-1E+1000"'],
  ["[1.2300,-1.2300,0,-0,0.000,-0.000,1e-999,-1e-999]", "map(-.)", "[-1.2300,1.2300,-0,0,-0.000,0.000,-1E-999,1E-999]"],
  ["13911860366432393", ". as $n | [-$n, $n, -(-$n)]", "[-13911860366432393,13911860366432393,13911860366432393]"],
  ["13911860366432393", "-(. + 0) | tojson", '"-13911860366432392"'],
  ["null", "-nan | tojson", '"null"'],
  ['"text"', "(-.)?", ""],
] as const) {
  test(`unary negation (jq 1.8.2): ${input} | ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    const output: string[] = [];
    for await (const value of new Interpreter(budget, new Map()).run(ast, parseJson(input, budget))) {
      output.push(await stringify(value, budget));
    }
    assert.equal(output.join("\n"), expected);
  });
}

test("negation accounts for the retained decimal sign before emitting", async () => {
  const budget = new Budget(resolveJqLimits({ maxValueBytes: 16 }), new AbortController().signal);
  const ast = parse("(-.)?", new Map(), budget);
  const input = parseJson("123456789012345", budget);
  const values = new Interpreter(budget, new Map()).run(ast, input);
  assert.equal((await values.next()).done, false);
  const longer = parseJson("9007199254740993", budget);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, longer).next(), JqLimitError);
});

test("negation stops its operand generator on cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const ast = parse("-repeat(.)", new Map(), budget);
  const input = parseJson("13911860366432393", budget);
  const values = new Interpreter(budget, new Map()).run(ast, input);
  assert.equal(await stringify((await values.next()).value!, budget), "-13911860366432393");
  const reason = new Error("cancel negation");
  controller.abort(reason);
  await assert.rejects(values.next(), reason);
});
