import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { Pattern } from "./text/regex.js";

const context = { signal: new AbortController().signal } as CommandContext;

test("yq quoted literals retain resource limits and cancellation", async () => {
  const source = String.raw`\Qabcdefghijklmnopqrstuvwxyz\E`;
  assert.throws(() => new Pattern(source, true, false, "yq", "", { maxPatternSource: 4 }), /source limit/u);
  assert.throws(() => new Pattern(source, true, false, "yq", "", { maxPatternInstructions: 10 }), /program limit/u);
  const pattern = new Pattern(source, true, false, "yq");
  await pattern.prepare(new Budget(context, {}));
  await assert.rejects(pattern.find("abcdefghijklmnopqrstuvwxyz", new Budget(context, { maxSteps: 1 })), /step limit/u);
  const reason = new Error("cancel quoted matching");
  const controller = new AbortController();
  const budget = new Budget({ signal: controller.signal } as CommandContext, {});
  controller.abort(reason);
  await assert.rejects(pattern.find("abc", budget), error => error === reason);
});

test("yq quote delimiters are invalid in classes and unmatched ends", () => {
  for (const source of [String.raw`[\Q]`, String.raw`\E`, String.raw`\Q\E*`]) {
    assert.throws(() => new Pattern(source, true, false, "yq"));
  }
});

test("Rust dialect still rejects Go quote delimiters", () => {
  assert.throws(() => new Pattern(String.raw`\Q.a\E`, true, false, "rust"), /Invalid escape/u);
});
