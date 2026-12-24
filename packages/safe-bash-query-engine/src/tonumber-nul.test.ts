import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";
import { Interpreter } from "./interpreter.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";

// Recorded with jq 1.8.2; no reference process runs in tests.
for (const [filter, stdout] of [
  ["\"123\\u0000456\" | try tonumber catch .", "\"string (\\\"123\\\\u0000456\\\") cannot be parsed as a number\"\n"],
  ["\"\\u0000123\" | try tonumber catch .", "\"string (\\\"\\\\u0000123\\\") cannot be parsed as a number\"\n"],
  ["\"123\\u0000\" | try tonumber catch .", "\"string (\\\"123\\\\u0000\\\") cannot be parsed as a number\"\n"],
  ["\"\\u0000\" | try tonumber catch .", "\"string (\\\"\\\\u0000\\\") cannot be parsed as a number\"\n"],
  ["\"123456789012345\\u0000\" | try tonumber catch .", "\"string (\\\"123456789012345\\\\u0000\\\") cannot be parsed as a number\"\n"],
  ["[\"0\",\"123\",\"-12.5\",\"1e3\",7] | map(tonumber)", "[0,123,-12.5,1E+3,7]\n"],
  ["[\"12\\u0000\",\"13\"] | map(tonumber?)", "[13]\n"],
  ["\"123\\u0000456\" | fromjson", "123\n"],
] as const) {
  test(`tonumber NUL handling (jq 1.8.2): ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      let output = "";
      for await (const value of session.run(null)) {
        output += await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 10000, limitName: "maxValueBytes" }) + "\n";
      }
      assert.equal(output, stdout);
    } finally { await session.close(); }
  });
}

for (const limits of [{ maxValueBytes: 64 }, { maxSteps: 100 }]) {
  test(`tonumber NUL errors cannot bypass ${Object.keys(limits)[0]}`, async () => {
    const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
    const ast = parse('try tonumber catch "caught"', new Map(), budget);
    await assert.rejects(new Interpreter(budget, new Map()).run(ast, "1".repeat(4096) + "\0").next(), JqLimitError);
  });
}

test("tonumber NUL errors respect cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const ast = parse('try tonumber catch "caught"', new Map(), budget);
  const reason = new Error("cancel tonumber");
  controller.abort(reason);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, "123\0").next(), reason);
});
