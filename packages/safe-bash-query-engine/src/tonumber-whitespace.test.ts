import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson, stringify } from "./input.js";
import { Interpreter } from "./interpreter.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";

// Compact jq 1.8.2 expectations; no native reference process runs in tests.
for (const [input, filter, expected] of [
  ['["1"," 1","1 ","\\t1","1\\n","+1",".5"]', 'map(try tonumber catch "rejected")', '[1,"rejected","rejected","rejected","rejected",1,0.5]'],
  ['["\\n1","1\\t","\\r1","1\\r"," ","1 2","1x"]', 'map(try tonumber catch "rejected")', '["rejected","rejected","rejected","rejected","rejected","rejected","rejected"]'],
  ['[" 1","1 ","\\t1","1\\n"]', 'map(fromjson)', '[1,1,1,1]'],
  ['[" 1","2","3\\n",".5"]', 'map(tonumber?)', '[2,0.5]'],
  ['[12345678901234567890.125,-12345678901234567890.125]', 'map(tonumber)', '[12345678901234567890.125,-12345678901234567890.125]'],
  ['["12345678901234567890.125","-12345678901234567890.125"]', 'map(tonumber)', '[12345678901234567890.125,-12345678901234567890.125]'],
] as const) {
  test(`tonumber whitespace (jq 1.8.2): ${input} | ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    const output: string[] = [];
    for await (const value of new Interpreter(budget, new Map()).run(ast, parseJson(input, budget))) {
      output.push(await stringify(value, budget));
    }
    assert.deepEqual(output, [expected]);
  });
}

for (const limits of [{ maxValueBytes: 64 }, { maxSteps: 100 }]) {
  test(`tonumber whitespace errors preserve ${Object.keys(limits)[0]}`, async () => {
    const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
    const ast = parse('try tonumber catch "caught"', new Map(), budget);
    await assert.rejects(new Interpreter(budget, new Map()).run(ast, "1".repeat(4096) + " ").next(), JqLimitError);
  });
}

test("tonumber whitespace errors preserve cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const ast = parse('try tonumber catch "caught"', new Map(), budget);
  const reason = new Error("cancel tonumber");
  controller.abort(reason);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, " 1").next(), reason);
});
