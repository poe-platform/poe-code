import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { Pattern } from "./text/regex.js";

// POSIX C-locale single-character collating symbols and equivalence classes.
for (const source of ["[[.a.]]", "[[=a=]]", "[a]"]) {
  test(`text pattern default collation: ${source}`, async () => {
    const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
    const pattern = new Pattern(`^${source}$`, false);
    for (const [subject, expected] of [["a", true], ["A", false], ["b", false]] as const) {
      assert.equal(!!await pattern.find(subject, budget), expected);
      assert.equal(await pattern.testStream((async function* () { yield subject; })(), budget), expected);
    }
  });
}

for (const source of ["[[.ab.]]", "[[=ab=]]", "[[..]]", "[[==]]", "[[.a]]", "[[=a]]"]) {
  test(`text pattern rejects invalid collation: ${source}`, () => {
    assert.throws(() => new Pattern(source, false), /invalid collation character/u);
  });
}

for (const [locale, source, subject, expected] of [
  ["en_US.UTF-8", "[a-z]", "é", true],
  ["en_US.UTF-8", "[a-z]", "A", false],
  ["en_US.UTF-8", "[a-z]", "B", true],
  ["sv_SE.UTF-8", "[a-z]", "ä", false],
  ["de_DE.UTF-8", "[a-z]", "ä", true],
  ["C.UTF-8", "[a-z]", "é", false],
  ["en_US.UTF-8", "[[=e=]]", "É", true],
  ["C", "[[=e=]]", "É", false],
] as const) test(`text pattern collation ${locale}: ${source} / ${subject}`, async () => {
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, {});
  const pattern = new Pattern(`^${source}$`, false, false, "sed", "", {}, true, locale);
  assert.equal(!!await pattern.find(subject, budget), expected);
  assert.equal(await pattern.testStream((async function* () { yield subject; })(), budget), expected);
});
