import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { Pattern, substitute } from "./index.js";

// Recorded with GNU sed 4.9, LC_ALL=C.UTF-8, s/PATTERN/[\1][\2]/.
for (const [source, input, start, groups, output] of [
  ["(a|ab)(b*)", "ab", 0, ["ab", "a", "b"], "[a][b]"],
  ["(a|ab)(b*)", "abb", 0, ["abb", "a", "bb"], "[a][bb]"],
  ["(a|ab)(b*)", "xab", 1, ["ab", "a", "b"], "x[a][b]"],
  ["(a|ab)(b*)", "xabb", 1, ["abb", "a", "bb"], "x[a][bb]"],
  ["(ab|a)(b*)", "ab", 0, ["ab", "ab", ""], "[ab][]"],
  ["(ab|a)(b*)", "abb", 0, ["abb", "ab", "b"], "[ab][b]"],
  ["(ab|a)(b*)", "xabb", 1, ["abb", "ab", "b"], "x[ab][b]"],
  ["(a|ab)()", "xabb", 1, ["ab", "ab", ""], "x[ab][]b"],
  ["(ab|a)()", "xabb", 1, ["ab", "ab", ""], "x[ab][]b"],
  ["(a*)(a*)", "aa", 0, ["aa", "aa", ""], "[aa][]"],
  ["(a|ab)(b*)\\1", "aba", 0, ["aba", "a", "b"], "[a][b]"],
] as const) test(`sed capture precedence: ${source} on ${input}`, async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
  const pattern = new Pattern(source, true, false, "sed");
  const match = await pattern.find(input, budget);
  assert.equal(match?.start, start);
  assert.equal(match?.end, start + groups[0].length);
  assert.deepEqual(match?.groups, groups);
  assert.equal((await substitute(input, pattern, "[\\1][\\2]", budget, false)).text, output);
});

test("ambiguous sed captures respect work and storage limits", async () => {
  for (const options of [{ maxSteps: 200 }, { maxBufferBytes: 256 }]) {
    const budget = new Budget({ signal: new AbortController().signal } as CommandContext, options);
    await assert.rejects(new Pattern("((a|aa)+)(a?)").find("a".repeat(32), budget), /limit exceeded/);
  }
});

test("ambiguous sed capture matching observes cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget({ signal: controller.signal } as CommandContext, {});
  const pattern = new Pattern("((a|aa)+)(a?)");
  await pattern.prepare(budget);
  controller.abort(new Error("cancelled"));
  await assert.rejects(pattern.find("a".repeat(32), budget), /cancelled/);
});
