import assert from "node:assert/strict";
import { test } from "node:test";
import { EreLedger } from "./ere/limits.js";
import { compileEre } from "./ere/syntax.js";
import { matchEre } from "./ere/matcher.js";

// Recorded GNU Bash 5.2/glibc results; locales are data, never host state.
for (const [collate, pattern, subject, expected] of [
  ["C.UTF-8", "[[:alpha:]]", "é", true],
  ["C.UTF-8", "[[:digit:]]", "٣", false],
  ["C.UTF-8", "[a-z]", "é", false],
  ["en_US.UTF-8", "[a-z]", "é", true],
  ["sv_SE.UTF-8", "[a-z]", "ä", false],
  ["de_DE.UTF-8", "[a-z]", "ä", true],
  ["en_US", "[a-z]", "b", true],
  ["en_US.UTF-8", "[[=e=]]", "É", true],
  ["C.UTF-8", "[[=e=]]", "É", false],
  ["en_US.UTF-8", "[[.é.]]", "é", true],
  ["en_US.UTF-8", "[[.é.]]", "e", false],
  ["en_US.UTF-8", "[^[:alpha:]]", "é", false],
] as const) {
  test(`ERE locale ${collate}: ${pattern} / ${subject}`, async () => {
    // Repeat to exercise compilation cache with the same pattern across locales.
    for (let repeat = 0; repeat < 2; repeat++) {
      const ledger = new EreLedger({ maxExpansionBytes: 100000, maxExpansionFields: 10000 });
      const program = await compileEre(`^(${pattern})$`, ledger, undefined, false,
        { ranges: true, classes: true, unicode: true, collate }, true);
      const result = await matchEre(program, subject, ledger);
      assert.equal(result.matched, expected);
      assert.deepEqual(result.values, expected ? [subject, subject] : []);
    }
  });
}

test("localized ERE matching preserves byte, work and cancellation limits", async () => {
  const profile = { ranges: true, classes: true, unicode: true, collate: "en_US.UTF-8" };
  const bounds = { maxExpansionBytes: 100000, maxExpansionFields: 10000 };
  const bytes = new EreLedger(bounds, { subjectBytes: 1 });
  const program = await compileEre("[a-z]", bytes, undefined, false, profile, true);
  await assert.rejects(matchEre(program, "é", bytes), /subjectBytes/u);
  const limited = new EreLedger(bounds, { work: 1 });
  await assert.rejects(compileEre("[a-z]", limited, undefined, false, profile, true), /work/u);
  const ledger = new EreLedger(bounds);
  const compiled = await compileEre("[a-z]", ledger, undefined, false, profile, true);
  const controller = new AbortController();
  const reason = new Error("cancel locale matching");
  controller.abort(reason);
  await assert.rejects(matchEre(compiled, "é", ledger, controller.signal), error => error === reason);
});

test("Unicode captures charge their UTF-8 bytes", async () => {
  const ledger = new EreLedger({ maxExpansionBytes: 3, maxExpansionFields: 10 });
  const program = await compileEre("(é)", ledger, undefined, false,
    { ranges: true, classes: true, unicode: true }, true);
  await assert.rejects(matchEre(program, "é", ledger), /captureBytes/u);
});
