import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { Pattern } from "./text/regex.js";

for (const [dialect, groups] of [
  ["awk", ["aa", "a", "a"]],
  ["sed", ["aa", "a", "a"]],
  ["jq", ["aa", "a", "a"]],
  ["jq-utf16", ["aa", "a", "a"]],
  ["rust", ["aa", "a", "a"]],
  ["rust-regex", ["aa", "a", "a"]],
  ["yq", ["aa", "a", "a"]],
] as const) test(`${dialect} keeps its capture precedence`, async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
  const match = await new Pattern("(a|aa)(a?)", true, false, dialect).find("aa", budget);
  assert.deepEqual(match?.groups, groups);
});

test("ambiguous awk captures remain bounded by matching work and storage", async () => {
  for (const options of [{ maxSteps: 200 }, { maxBufferBytes: 256 }]) {
    const budget = new Budget({ signal: new AbortController().signal } as CommandContext, options);
    await assert.rejects(new Pattern("((a|aa)+)(a?)", true, false, "awk").find("a".repeat(32), budget), /limit exceeded/);
  }
});

for (const [source, groups] of [
  ["(|a|aa)(a*)", ["aa", "a", "a"]],
  ["(|aa|a)(a*)", ["aa", "aa", ""]],
  ["(()|a)(a*)", ["aa", "", "", "aa"]],
  ["((b)?|a)(a*)", ["aa", "", undefined, "aa"]],
] as const) test(`awk preserves GNU empty-alternative ordering: ${source}`, async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
  assert.deepEqual((await new Pattern(source, true, false, "awk").find("aa", budget))?.groups, groups);
});
