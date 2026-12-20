import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, trySubstituteSync } from "./text/regex.js";

// Recorded GNU sed 4.9 N;s/anchor/X/gm results, without the final output separator.
for (const locale of ["C", "C.UTF-8"]) for (const [input, beginning, end] of [
  ["a\0b", "Xa\0Xb", "aX\0bX"],
  ["\0b", "X\0Xb", "X\0bX"],
  ["a\0", "Xa\0X", "aX\0X"],
  ["\0", "X\0X", "X\0X"],
  ["é\0b", "Xé\0Xb", "éX\0bX"],
  ["a\nb\0b\na", "Xa\nb\0Xb\na", "a\nbX\0b\naX"],
] as const) test(`sed NUL absolute anchors ${locale} ${JSON.stringify(input)}`, async () => {
  const env: CommandContext["env"] = { LC_ALL: locale };
  const budget = new Budget({ signal: new AbortController().signal, env } as CommandContext, {});
  for (const [source, expected] of [["\\`", beginning], ["\\'", end]] as const) {
    const pattern = new BytePattern(source, false, false, "sed", "mz");
    await pattern.prepare(budget);
    const result = await trySubstituteSync(Buffer.from(input).toString("latin1"), pattern, "X", budget, true);
    assert.equal(result.text, Buffer.from(expected).toString("latin1"));
  }
});

for (const [source, modifiers, input, expected] of [
  ["\\`", "z", "a\0b", "Xa\0b"],
  ["\\'", "z", "a\0b", "a\0bX"],
  ["\\`", "m", "a\nb", "Xa\nb"],
  ["\\'", "m", "a\nb", "a\nbX"],
  ["\\`b", "mz", "a\0b", "a\0X"],
  ["a\\'", "mz", "a\0b", "X\0b"],
  ["\\`(a|b)\\'", "mz", "a\0b", "X\0X"],
  ["\\`(a)\\1\\'", "mz", "aa\0aa", "X\0X"],
] as const) test(`sed absolute anchor scope ${source} (${modifiers})`, async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
  const pattern = new BytePattern(source, true, false, "sed", modifiers);
  await pattern.prepare(budget);
  assert.equal((await trySubstituteSync(input, pattern, "X", budget, true)).text, expected);
});
