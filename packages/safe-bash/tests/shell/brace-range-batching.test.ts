import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { tryFastExpandBraceRange } from "../../src/shell/brace-expansion.js";
import type { Word } from "../../src/shell/parser.js";
import { Budget, resolveLimits } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const command of [
  (count: number) => `for j in {1..3}; do for i in {1..${count}}; do break; done; done; say "$j $i"`,
  (count: number) => `for j in {1..3}; do set -- {1..${count}}; done; say "$# $1 \${!#}"`,
]) test(`large numeric braces batch expansion in ${command(1)}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const counts: number[] = [];
  for (const count of [16384, 16385, 32769]) {
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      hook.enable();
      const result = await shell.exec(command(count));
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, command(1).includes("break") ? "3 1\n" : `${count} 1 ${count}\n`);
      counts.push(promises);
    } finally { hook.disable(); }
  }
  context.diagnostic(`promises for 16384, 16385, 32769 fields: ${counts.join(", ")}`);
  assert.ok(counts[1]! < counts[0]! + 1024, `per-field async work: ${counts}`);
  assert.ok(counts[2]! < counts[0]! + 2048, `per-field async work: ${counts}`);
});

for (const descending of [false, true]) test(`large numeric braces preserve every field, descending=${descending}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const start = descending ? 16385 : -1;
  const end = descending ? -1 : 16385;
  const result = await shell.exec(`args é{${start}..${end}}尾`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), Array.from({ length: 16387 }, (_, index) => `é${start + (descending ? -index : index)}尾`));
});

for (const frozen of [false, true]) test(`large brace caches recheck limits and retain exact accounting, frozen=${frozen}`, async context => {
  const word: Word = { offset: 0, parts: [{ kind: "text", value: "é{16385..1}尾", quoted: false }] };
  if (frozen) Object.freeze(word);
  const expected = Array.from({ length: 16385 }, (_, index) => `é${16385 - index}尾`);
  const bytes = expected.length * 32 + expected.reduce((sum, field) => sum + field.length * 2, 0);
  const budget = new Budget(resolveLimits({ maxExpansionBytes: bytes + 64 }));
  context.after(() => { budget.close(); budget.values.close(); });
  // A synchronous probe must not negatively cache a valid large range.
  assert.equal(tryFastExpandBraceRange(word, budget), undefined);
  for (let repetition = 0; repetition < 2; repetition++) {
    const scope = budget.values.scope();
    try {
      const values = await tryFastExpandBraceRange(word, budget, amount => scope.reserveBytes(amount), budget.signal);
      assert.deepEqual(values, expected);
      assert.deepEqual(budget.values.usage, { bytes: bytes + 64, slots: 1 });
    } finally { scope.close(); }
    assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  }
  for (const limits of [{ maxExpansionFields: 16384 }, { maxExpansionBytes: 16385 * 10 - 1 }]) {
    const limited = new Budget(resolveLimits(limits));
    try { assert.equal(await tryFastExpandBraceRange(word, limited, undefined, limited.signal), undefined); }
    finally { limited.close(); }
  }
  const limited = new Budget(resolveLimits({ maxExpansionBytes: bytes + 63 }));
  const scope = limited.values.scope();
  try {
    await assert.rejects(async () => tryFastExpandBraceRange(word, limited, amount => scope.reserveBytes(amount), limited.signal),
      error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  } finally { scope.close(); limited.close(); limited.values.close(); }
});

test("large brace expansion cancels between batches without caching partial fields", async context => {
  const word: Word = { offset: 0, parts: [{ kind: "text", value: "{1..32769}", quoted: false }] };
  const budget = new Budget(resolveLimits());
  context.after(() => { budget.close(); budget.values.close(); });
  const reason = Object.freeze({ cancelled: "numeric braces" });
  const scope = budget.values.scope();
  let yields = 0;
  registerYieldCheckpoint(budget.signal, () => {
    if (++yields === 2) budget.controller.abort(reason);
  });
  try {
    await assert.rejects(async () => tryFastExpandBraceRange(word, budget, amount => scope.reserveBytes(amount), budget.signal), error => error === reason);
  } finally { scope.close(); }
  assert.equal(yields, 2);
  assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  const retry = new Budget(resolveLimits());
  try {
    const values = await tryFastExpandBraceRange(word, retry, undefined, retry.signal);
    assert.deepEqual(values, Array.from({ length: 32769 }, (_, index) => String(index + 1)));
  } finally { retry.close(); }
});

for (const [limit, maximum, source] of [
  ["maxExpansionFields", 16384, "for i in {1..16385}; do observe; break; done"],
  ["maxExpansionFields", 16385, "observe {1..16385}"],
  ["maxExpansionBytes", 16385 * 5 - 1, "observe {1..16385}"],
  ["maxExpansionBytes", 16385 * 32, "observe {1..16385}"],
] as const) test(`large brace expansion checks ${limit}=${maximum} before command effects`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let calls = 0;
  shell.register({ name: "observe", execute() { calls++; return { exitCode: 0 }; } });
  await assert.rejects(shell.exec(source, { limits: { [limit]: maximum } }),
    error => error instanceof ShellLimitError && error.limit === limit);
  assert.equal(calls, 0);
});

test("admitted numeric ranges can cancel before allocating every field", async context => {
  const budget = new Budget(resolveLimits());
  context.after(() => budget.close());
  const word: Word = { offset: 0, parts: [{ kind: "text", value: "{1..4294967296}", quoted: false }] };
  const reason = new Error("cancel large range");
  const immediate = setImmediate(() => budget.controller.abort(reason));
  context.after(() => clearImmediate(immediate));
  await assert.rejects(async () => tryFastExpandBraceRange(word, budget, undefined, budget.signal), error => error === reason);
});
