import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, trySubstituteSync } from "./text/regex.js";

// Recorded GNU sed 4.9 results for -z 'N;s/<source>/X/g[m]'.
// Inputs and outputs omit the final record terminator outside the pattern space.
for (const locale of ["C", "C.UTF-8"]) {
  for (const [source, input, multiline, ordinary] of [
    ["\\S", "a\0b", "X\0X", "XXX"],
    ["\\S", "\0b", "\0X", "XX"],
    ["\\S", "a\0", "X\0", "XX"],
    ["\\S", "\0", "\0", "X"],
    ["\\S", "a\nb\0b\na", "X\nX\0X\nX", "X\nXXX\nX"],
    ["\\W", "a\0b", "a\0b", "aXb"],
    ["\\W", "a\nb\0b\na", "aXb\0bXa", "aXbXbXa"],
    ["\\W", "1\0 ", "1\0X", "1XX"],
    ["[[:cntrl:]]", "a\0b", "a\0b", "aXb"],
    ["[[:cntrl:]]", "a\nb\0b\na", "aXb\0bXa", "aXbXbXa"],
    ["[[:cntrl:]]", "1\0 ", "1\0 ", "1X "],
    ["a[[:cntrl:]]b", "a\0b", "a\0b", "X"],
  ] as const) {
    for (const [modifiers, expected] of [["mz", multiline], ["z", ordinary]] as const) {
      test(`sed ${locale} ${modifiers} ${source} on ${JSON.stringify(input)}`, async () => {
        const env: Record<string, string> = { LC_ALL: locale };
        const budget = new Budget({ signal: new AbortController().signal, env } as CommandContext, { maxSteps: 1000, maxBufferBytes: 1024 });
        const pattern = new BytePattern(source, true, false, "sed", modifiers);
        await pattern.prepare(budget);
        assert.equal((await trySubstituteSync(input, pattern, "X", budget, true)).text, expected);
      });
    }
  }

  test(`sed ${locale} multiline NUL classes preserve locale character widths`, async () => {
    const env: Record<string, string> = { LC_ALL: locale };
    const budget = new Budget({ signal: new AbortController().signal, env } as CommandContext, { maxSteps: 1000, maxBufferBytes: 1024 });
    const pattern = new BytePattern("\\S", true, false, "sed", "mz");
    await pattern.prepare(budget);
    assert.equal((await trySubstituteSync("\xc3\xa9\0b", pattern, "X", budget, true)).text, locale === "C" ? "XX\0X" : "X\0X");
  });
}
