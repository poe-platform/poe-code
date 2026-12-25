import assert from "node:assert/strict";
import { test } from "node:test";
import cases from "./object-keys-cases.json" with { type: "json" };
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";
import { stringify } from "./input.js";

// Recorded with jq 1.8.2; no reference process runs in tests.
for (const { filter, exitCode, stderr } of cases) {
  test(`constant object keys fail compilation: ${filter}`, () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    assert.throws(() => parse(filter, new Map(), budget), {
      exitCode,
      message: stderr.slice(4, -1),
    });
  });
}

for (const [filter, input, expected] of [
  ['{("key"):1}', null, { key: 1 }],
  ['{(.):1}', "key", { key: 1 }],
  ['{(.key):1}', { key: "name" }, { name: 1 }],
  ['. as $key | {($key):1}', "key", { key: 1 }],
  ['{(0 | tostring):1}', null, { "0": 1 }],
] satisfies [string, Json, Json][]) {
  test(`string object keys still run: ${filter}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const results: Json[] = [];
    for await (const value of new Interpreter(budget, new Map()).run(parse(filter, new Map(), budget), input)) results.push(value);
    // Numeric literals retain their decimal representation internally.
    assert.deepEqual(JSON.parse(await stringify(results, budget)), [expected]);
  });
}

test("dynamic non-string keys remain runtime errors", async () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  const ast = parse("{(.):1}", new Map(), budget);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, 0).next(), { exitCode: 5 });
});

test("constant key validation preserves cancellation and resource limits", () => {
  const controller = new AbortController();
  const reason = new Error("cancel compile");
  controller.abort(reason);
  assert.throws(() => parse("{(0):1}", new Map(), new Budget(resolveJqLimits(), controller.signal)), error => error === reason);
  for (const [limits, message] of [
    [{ maxSteps: 2 }, "maxSteps limit exceeded"],
    [{ maxOutputBytes: 30 }, "maxOutputBytes limit exceeded"],
  ] as const) {
    const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
    assert.throws(() => parse("{(0):1}", new Map(), budget), { message });
  }
});
