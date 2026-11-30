import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { Pattern } from "./text/regex.js";

const context = { signal: new AbortController().signal } as CommandContext;

test("yq counted repetitions retain resource limits and cancellation", async () => {
  assert.throws(() => new Pattern("a{1000}", true, false, "yq", "", { maxPatternSource: 4 }), /source limit/u);
  assert.throws(() => new Pattern("((a){10}){100}", true, false, "yq", "", { maxPatternDepth: 1 }), /depth limit/u);
  assert.throws(() => new Pattern("a{1000}", true, false, "yq", "", { maxPatternInstructions: 10 }), /program limit/u);
  const pattern = new Pattern("a{1,1000}", true, false, "yq");
  await pattern.prepare(new Budget(context, {}));
  await assert.rejects(pattern.find("a".repeat(1000), new Budget(context, { maxSteps: 10 })), /step limit/u);
  const controller = new AbortController();
  const reason = new Error("cancel repeated matching");
  const budget = new Budget({ signal: controller.signal } as CommandContext, {});
  controller.abort(reason);
  await assert.rejects(pattern.find("aaa", budget), error => error === reason);
});

for (const dialect of ["sed", "awk", "jq", "rust"] as const) test(`${dialect} keeps counts above Go's limit`, async () => {
  const pattern = new Pattern("a{1001}", true, false, dialect);
  assert.equal((await pattern.find("a".repeat(1001), new Budget(context, {})))?.groups[0], "a".repeat(1001));
});

test("Rust dialect keeps possessive and omitted-minimum repetition", async () => {
  for (const [source, expected] of [["a{,2}", "aa"], ["a++", "aaa"], ["a*+a", undefined]] as const) {
    const pattern = new Pattern(source, true, false, "rust");
    assert.equal((await pattern.find("aaa", new Budget(context, {})))?.groups[0], expected);
  }
});
