import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { Pattern } from "./text/regex.js";

const context = { signal: new AbortController().signal } as CommandContext;

test("yq quoted literals retain source and instruction limits", async () => {
  const source = String.raw`\Q.a[]\E`;
  assert.throws(() => new Pattern(source, true, false, "yq", "", { maxPatternSource: 4 }), /source limit/u);
  assert.throws(() => new Pattern(source, true, false, "yq", "", { maxPatternInstructions: 4 }), /program limit/u);
  const pattern = new Pattern(source, true, false, "yq");
  await pattern.prepare(new Budget(context, {}));
  await assert.rejects(pattern.find(".a[]", new Budget(context, { maxPatternInstructions: 4 })), /program limit/u);
});

test("yq quoted matching retains work limits and cancellation", async () => {
  const pattern = new Pattern(String.raw`\Q.a\E+`, true, false, "yq");
  await pattern.prepare(new Budget(context, {}));
  await assert.rejects(pattern.find("." + "a".repeat(200), new Budget(context, { maxSteps: 20 })), /step limit/u);
  const controller = new AbortController();
  const reason = new Error("cancel quoted matching");
  const budget = new Budget({ signal: controller.signal } as CommandContext, {});
  controller.abort(reason);
  await assert.rejects(pattern.find(".a", budget), error => error === reason);
});

test("Go quoting does not change other regex dialects", async () => {
  const source = String.raw`\Q.a\E`;
  assert.throws(() => new Pattern(source, true, false, "rust"), /Invalid escape/u);
  for (const dialect of ["sed", "awk", "jq"] as const) {
    const pattern = new Pattern(source, true, false, dialect);
    assert.equal((await pattern.find("QxaE", new Budget(context, {})))?.groups[0], "QxaE");
  }
});
