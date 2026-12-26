import assert from "node:assert/strict";
import test from "node:test";
import { compilePattern, compilePatternBoundaries, matchesPattern } from "./shell/pattern.js";

function work() {
  return { remaining: 100_000, steps: 0, signal: new AbortController().signal,
    exhausted(): never { throw new Error("pattern budget exhausted"); } };
}

// Recorded GNU Bash C.UTF-8 single-character mappings, including controls.
for (const [subject, literal, expected] of [
  ["İ", "i", true], ["i", "İ", true], ["I", "İ", true],
  ["ı", "i", false], ["ı", "İ", false], ["I", "i", true],
  ["Å", "å", true], ["Ω", "ω", true], ["ß", "ss", false],
] as const) {
  for (const pattern of [literal, `${literal}*`, `[${literal}]`, `@(${literal}|x)`]) {
    test(`case folding ${pattern} / ${subject}`, async () => {
      assert.equal(await matchesPattern(pattern, subject, work(), true, true,
        { collate: "C.UTF-8", ctype: "C.UTF-8" }), expected);
      for (const steps of [0, 127]) {
        const budget = work();
        const match = await compilePattern(pattern, budget, true, true);
        budget.steps = steps;
        assert.equal(await match(subject), expected);
      }
      const boundaries = await compilePatternBoundaries(pattern, work(), true, true);
      assert.equal((await boundaries(subject))[0], expected ? subject.length : -1);
      assert.equal(await matchesPattern(pattern, subject, work(), false, true), false);
    });
  }
}

for (const [pattern, subject, expected] of [
  ["[!i]", "İ", false], ["[!İ]", "i", false], ["[!İ]", "ı", true],
  ["[I-J]", "İ", true], ["[h-j]", "İ", true],
  ["[İ[:digit:]]", "i", true], ["[!İ[:digit:]]", "I", false],
] as const) test(`case folding bracket ${pattern} / ${subject}`, async () => {
  assert.equal(await matchesPattern(pattern, subject, work(), true), expected);
});
