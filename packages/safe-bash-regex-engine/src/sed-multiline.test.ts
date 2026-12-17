import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, trySubstituteSync } from "./text/regex.js";

// Recorded GNU sed 4.9 results for a pattern space containing "a\nb".
for (const [source, modifiers, expected] of [
  ["^b", "m", "a\nX"],
  ["a$", "m", "X\nb"],
  ["^", "m", "Xa\nXb"],
  ["$", "m", "aX\nbX"],
  [".", "m", "X\nX"],
  ["[^x]", "m", "X\nX"],
  ["\\`", "m", "Xa\nb"],
  ["\\'", "m", "a\nbX"],
  ["^b", "", "a\nb"],
  ["a$", "", "a\nb"],
  [".", "", "XXX"],
  ["^b(.*)", "m", "a\nX"],
] as const) test(`sed multiline ${source} (${modifiers})`, async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
  const pattern = new BytePattern(source, true, false, "sed", modifiers);
  await pattern.prepare(budget);
  assert.equal((await trySubstituteSync("a\nb", pattern, "X", budget, true)).text, expected);
});
