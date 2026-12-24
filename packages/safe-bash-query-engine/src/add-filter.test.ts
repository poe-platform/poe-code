import assert from "node:assert/strict";
import { test } from "node:test";
import cases from "./add-filter-cases.json" with { type: "json" };
import { createYqQuerySession } from "./query-core.js";
import { Interpreter } from "./interpreter.js";
import { parse } from "./parser.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";

// Recorded with jq 1.8.2; no reference process runs in tests.
for (const { filter, stdout } of cases) {
  test(`add(filter) (jq 1.8.2): ${filter}`, async () => {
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

test("add folds a stream larger than the collection and value budgets", async () => {
  const budget = new Budget(resolveJqLimits({ maxCollectionSize: 2, maxValueBytes: 16 }), new AbortController().signal);
  const ast = parse("add(range(1000))", new Map(), budget);
  const results = new Interpreter(budget, new Map()).run(ast, null);
  assert.deepEqual(await results.next(), { value: 499500, done: false });
  assert.equal((await results.next()).done, true);
});

for (const [filter, limits, name] of [
  ['try add(range(1000000)) catch "caught"', { maxSteps: 200 }, "maxSteps"],
  ['try add(range(100) | [.]) catch "caught"', { maxCollectionSize: 2 }, "maxCollectionSize"],
  ['try add(range(100) | "abcd") catch "caught"', { maxValueBytes: 16 }, "maxValueBytes"],
] as const) {
  test(`add cannot catch ${name} exhaustion`, async () => {
    const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    await assert.rejects(new Interpreter(budget, new Map()).run(ast, null).next(),
      (error: unknown) => error instanceof JqLimitError && error.message.includes(name));
  });
}

test("add remains cancellable while folding", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const ast = parse("add(range(1000000))", new Map(), budget);
  const pending = new Interpreter(budget, new Map()).run(ast, null).next();
  const reason = new Error("cancel add");
  controller.abort(reason);
  await assert.rejects(pending, reason);
});
