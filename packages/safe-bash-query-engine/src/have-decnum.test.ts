import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson, stringify } from "./input.js";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";

// Recorded jq 1.8.2 decimal-enabled results. Arithmetic still uses doubles.
for (const [input, filter, expected] of [
  ["null", "have_decnum", "true"],
  ["[null,false,1,\"x\",[],{}]", "map(have_decnum)", "[true,true,true,true,true,true]"],
  ["[13911860366432393]", '.[0] | tostring | . == if have_decnum then "13911860366432393" else "13911860366432392" end', "true"],
  ["null", '13911860366432393 | tojson', '"13911860366432393"'],
  ["[9007199254740993,18446744073709551617,1.2300,1e-999,1e999]", 'map(tojson)', '["9007199254740993","18446744073709551617","1.2300","1E-999","1E+999"]'],
  ["null", '[13911860366432393,13911860366432393 + 0] | map(tojson)', '["13911860366432393","13911860366432392"]'],
  ["null", 'builtins | map(select(. == "have_decnum/0"))', '["have_decnum/0"]'],
] as const) {
  test(`have_decnum: ${input} | ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    const interpreter = new Interpreter(budget, new Map());
    const actual = [];
    for await (const value of interpreter.run(ast, parseJson(input, budget))) {
      actual.push(await stringify(value, budget));
    }
    assert.deepEqual(actual, [expected]);
  });
}

test("have_decnum accepts no arguments", () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  assert.throws(() => parse("have_decnum(1)", new Map(), budget), /have_decnum\/1 is not defined/);
});

test("have_decnum preserves step limits and cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits({ maxSteps: 100 }), controller.signal);
  const ast = parse("map(have_decnum)", new Map(), budget);
  const interpreter = new Interpreter(budget, new Map());
  await assert.rejects(interpreter.run(ast, Array(100).fill(null)).next(), /maxSteps/);
  const reason = new Error("cancelled");
  controller.abort(reason);
  await assert.rejects(interpreter.run(ast, [null]).next(), reason);
});
