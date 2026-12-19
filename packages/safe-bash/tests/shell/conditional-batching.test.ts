import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { evaluateConditional, type ConditionalExpression } from "../../src/shell/conditional.js";

function chain(kind: "and" | "or", size: number): ConditionalExpression {
  const leaf: ConditionalExpression = {
    kind: "unary", operator: "-n",
    operand: { parts: [{ kind: "text", value: "unused", quoted: false }], offset: 0 },
  };
  let expression: ConditionalExpression = leaf;
  for (let index = 0; index < size; index++) expression = { kind, left: expression, right: leaf };
  return expression;
}

for (const kind of ["or", "and"] as const) test(`decided ${kind} chains only schedule work checkpoints`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const signal = new AbortController().signal;
  const first = chain(kind, 0);
  const counts: number[] = [];
  for (const grouped of [true, false]) {
    const expression: ConditionalExpression = grouped
      ? { kind, left: first, right: chain(kind, 1999) }
      : chain(kind, 2000);
    // The leftmost leaf is the only operand that may be expanded.
    let expansions = 0;
    const work = { remaining: 8192, signal, exhausted: () => assert.fail("work exhausted") };
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      hook.enable();
      const result = await evaluateConditional(expression, {
        fs, cwd: "/", signal, locale: "C", work,
        expand: async () => { assert.equal(++expansions, 1); return kind === "or" ? "yes" : ""; },
        arithmetic: () => assert.fail("unexpected arithmetic"),
        present: () => assert.fail("unexpected variable lookup"),
        option: () => assert.fail("unexpected option lookup"),
        reference: () => assert.fail("unexpected reference lookup"),
      });
      hook.disable();
      assert.equal(result, kind === "or" ? 0 : 1);
      assert.equal(expansions, 1);
      assert.equal(work.remaining, 8192 - (grouped ? 3 : 4001));
      counts.push(promises);
    } finally { hook.disable(); }
  }
  t.diagnostic(`grouped and flat: ${counts.join(", ")} promises`);
  assert.ok(counts[1]! < counts[0]! + 64, `per-transition promises: ${counts}`);
});

for (const stop of ["exhaustion", "cancellation"] as const) test(`conditional bookkeeping preserves ${stop} before expanding operands`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const signal = controller.signal;
  const reason = new Error(stop);
  const work = { remaining: stop === "exhaustion" ? 100 : 9000, signal, exhausted: () => { throw reason; } };
  if (stop === "cancellation") {
    const immediate = setImmediate(() => controller.abort(reason));
    t.after(() => clearImmediate(immediate));
  }
  await assert.rejects(evaluateConditional(chain("or", 2000), {
    fs, cwd: "/", signal, locale: "C", work,
    expand: () => assert.fail("unexpected expansion"),
    arithmetic: () => assert.fail("unexpected arithmetic"),
    present: () => assert.fail("unexpected variable lookup"),
    option: () => assert.fail("unexpected option lookup"),
    reference: () => assert.fail("unexpected reference lookup"),
  }), error => error === reason);
  assert.equal(work.remaining, stop === "exhaustion" ? 0 : 8191);
});
