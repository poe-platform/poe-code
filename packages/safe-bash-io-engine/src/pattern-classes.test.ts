import assert from "node:assert/strict";
import { test } from "node:test";
import { compilePattern, compilePatternBoundaries } from "./shell/pattern.js";

function work() {
  return { remaining: 100000, signal: new AbortController().signal,
    exhausted(): never { throw new Error("budget exhausted"); } };
}

// Recorded C.UTF-8/glibc classes: non-ASCII decimal digits are alpha, not digit.
for (const [name, value, expected] of [
  ["alpha", "東", true], ["alpha", "é", true], ["alpha", "٥", true],
  ["upper", "Å", true], ["lower", "é", true], ["digit", "٥", false],
  ["digit", "1", true], ["punct", "_", true],
] as const) {
  for (const unicode of [false, true]) test(`compiled ${name} ${value}, unicode=${unicode}`, async () => {
    const matched = expected && (unicode || value.charCodeAt(0) < 128);
    for (const pattern of [`[[:${name}:]]`, `@([[:${name}:]]|x)`]) {
      const match = await compilePattern(pattern, work(), false, true, false, false, unicode);
      assert.equal(await match(value), matched);
      const boundaries = await compilePatternBoundaries(pattern, work(), false, true, unicode);
      assert.equal((await boundaries(value))[0] === value.length, matched);
    }
  });
}
