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

for (const [source, input, expected] of [
  ["^b", "a\0b", "a\0X"],
  ["a$", "a\0b", "X\0b"],
  [".", "a\0b", "X\0X"],
  ["[^x]", "a\0b", "X\0X"],
  ["^b", "a\nb", "a\nb"],
  [".", "a\nb", "X\nX"],
  ["^b(.*)", "a\0b", "a\0X"],
] as const) test(`sed zero-delimited multiline ${source} ${JSON.stringify(input)}`, async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
  const pattern = new BytePattern(source, true, false, "sed", "mz");
  await pattern.prepare(budget);
  assert.equal((await trySubstituteSync(input, pattern, "X", budget, true)).text, expected);
});

// Recorded GNU sed 4.9 substitutions, before the final record delimiter.
for (const locale of ["C", "C.UTF-8"]) {
  for (const source of [".", "[^z]"]) {
    for (const [modifiers, input, expected] of [
      ["mz", "a\nb\0b\na", "X\nX\0X\nX"],
      ["mz", "\0a\n\0", "\0X\n\0"],
      ["mz", "é\n\0b", locale === "C" ? "XX\n\0X" : "X\n\0X"],
      ["m", "a\nb\0b\na", "X\nXXX\nX"],
      ["z", "a\nb\0b\na", "XXXXXXX"],
    ] as const) test(`sed consuming ${source} (${modifiers}, ${locale}, ${JSON.stringify(input)})`, async () => {
      const env: Record<string, string> = { LC_ALL: locale };
      const budget = new Budget({ signal: new AbortController().signal, env } as CommandContext, { maxSteps: 1000, maxBufferBytes: 1024 });
      const pattern = new BytePattern(source, false, false, "sed", modifiers);
      await pattern.prepare(budget);
      const result = await trySubstituteSync(Buffer.from(input).toString("latin1"), pattern, "X", budget, true);
      assert.equal(result.text, expected);
    });
  }
  for (const [source, expected] of [
    ["\\n", "aXb\0bXa"],
    ["[\\n]", "aXb\0bXa"],
  ] as const) test(`sed positive separator match ${JSON.stringify(source)} (${locale})`, async () => {
    const env: Record<string, string> = { LC_ALL: locale };
    const budget = new Budget({ signal: new AbortController().signal, env } as CommandContext, { maxSteps: 1000, maxBufferBytes: 1024 });
    const pattern = new BytePattern(source, false, false, "sed", "mz");
    await pattern.prepare(budget);
    assert.equal((await trySubstituteSync("a\nb\0b\na", pattern, "X", budget, true)).text, expected);
  });
}
