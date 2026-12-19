import assert from "node:assert/strict";
import { test } from "node:test";
import type { WordPart } from "../../src/shell/parser.js";
import { Budget, defaultLimits, RootShellState } from "../../src/shell/runtime.js";
import { expandTildes } from "../../src/shell/tilde-expansion.js";

for (const assignmentStart of [undefined, 0, 2]) {
  test(`tilde search skips literal suffixes at assignment offset ${assignmentStart}`, context => {
    const state = new RootShellState("/", { HOME: "/home/me" }, undefined, undefined);
    const budget = new Budget(defaultLimits);
    context.after(() => budget.close());
    for (const size of [8, 4096]) {
      const suffix = "/bin:" + "/opt/packages/bin:".repeat(size);
      const prefix = assignmentStart === 2 ? "v=" : "";
      const value = `${prefix}~${suffix}`;
      let reads = 0;
      const part: WordPart = { kind: "text", quoted: false, get value() { reads++; return value; } };
      const result = expandTildes([part], state, budget, assignmentStart);
      assert.equal(result.map(part => part.kind === "text" ? part.value : "").join(""), `${prefix}/home/me${suffix}`);
      assert.ok(reads < 100, `${size} literal directories required ${reads} text reads`);
    }
  });
}

test("tilde search visits successive markers without rescanning previous spans", context => {
  const state = new RootShellState("/", { HOME: "/home/me" }, undefined, undefined);
  const budget = new Budget(defaultLimits);
  context.after(() => budget.close());
  const span = "/bin:" + "/opt/packages/bin:".repeat(128);
  const value = `~${span}~missing${span}~${span}~`;
  let reads = 0;
  const part: WordPart = { kind: "text", quoted: false, get value() { reads++; return value; } };
  const result = expandTildes([part], state, budget, 0);
  assert.equal(result.map(part => part.kind === "text" ? part.value : "").join(""), `/home/me${span}~missing${span}/home/me${span}/home/me`);
  assert.ok(reads < 200, `four markers required ${reads} text reads`);
});

test("tilde search checks cancellation after scanning a literal suffix", context => {
  const state = new RootShellState("/", { HOME: "/home/me" }, undefined, undefined);
  const budget = new Budget(defaultLimits);
  context.after(() => budget.close());
  const suffix = "/opt/packages/bin:".repeat(4096);
  const value = `~/${suffix}`;
  const reason = { cancelled: "literal suffix scan" };
  const indexOf = String.prototype.indexOf;
  context.mock.method(String.prototype, "indexOf", function (this: string, search: string, position?: number) {
    const result = indexOf.call(this, search, position);
    if (this === value && search === ":~") budget.abort(reason);
    return result;
  });
  assert.throws(() => expandTildes([{ kind: "text", quoted: false, value }], state, budget, 0), error => error === reason);
});

test("tilde search keeps checkpoints inside long unresolved prefixes", context => {
  const state = new RootShellState("/", { HOME: "/home/me" }, undefined, undefined);
  const budget = new Budget(defaultLimits);
  context.after(() => budget.close());
  const checkpoint = context.mock.method(budget, "cpuCheckpoint");
  const part: WordPart = { kind: "text", quoted: false, value: `~${"unknown".repeat(1024)}/bin:~` };
  const result = expandTildes([part], state, budget, 0);
  assert.equal(result.map(part => part.kind === "text" ? part.value : "").join(""), part.value.slice(0, -1) + "/home/me");
  assert.ok(checkpoint.mock.callCount() >= 7);
});
