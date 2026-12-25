import assert from "node:assert/strict";
import test from "node:test";
import { Pattern, substitute } from "./index.js";
import { Budget } from "./text/budget.js";
import type { CommandContext } from "safe-bash-contracts";

// Recorded GNU sed 4.9, LC_ALL=C: invalid BRE programs exit 1 without stdout.
for (const source of ["a**", "a\\+*", "a\\{1,2\\}*", "a\\?*", "\\(a**\\)"]) {
  test(`sed rejects a BRE star after repetition: ${source}`, () => {
    assert.throws(() => new Pattern(source, false, false, "sed"), /repetition/);
  });
}

// GNU accepts these compositions and literal stars; a blanket ban is incorrect.
for (const [source, extended, input, expected] of [
  ["a**", true, "aa b", "X XbX"],
  ["a\\+\\?", false, "aa b", "X XbX"],
  ["a*\\+", false, "aa b", "X XbX"],
  ["\\(a*\\)*", false, "aa b", "X XbX"],
  ["a\\**", false, "aa** b", "XX b"],
  ["[a*]*", false, "aa** b", "X XbX"],
  ["**", false, "** b", "X XbX"],
] as const) {
  test(`sed retains valid ${extended ? "ERE" : "BRE"} repetition: ${source}`, async () => {
    const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
    assert.equal((await substitute(input, new Pattern(source, extended, false, "sed"), "X", budget, true)).text, expected);
  });
}
