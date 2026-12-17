import assert from "node:assert/strict";
import { test } from "node:test";
import { EreLedger } from "./ere/limits.js";
import { compileEre, tryCompileEreSync } from "./ere/syntax.js";
import { matchEre, prepareUtf8EreSubject, canFastSyncEreProgram } from "./ere/matcher.js";

// Recorded GNU grep -E, C locale: leftmost longest whole-match spans.
for (const [pattern, subject, expected] of [
  [String.raw`(a)\1`, "aa ab", "aa"],
  [String.raw`(a)\1`, "ab", undefined],
  [String.raw`(a|aa)\1`, "aaaa", "aaaa"],
  [String.raw`(a)?b\1`, "b", undefined],
  [String.raw`()\1a`, "a", "a"],
  ["[[.a.]]+", "baa", "aa"],
  ["[[=a=]]+", "baa", "aa"],
  ["[a-c]+", "abcd", "abc"],
  ["[[.a.]-[.c.]]+", "abcd", "abc"],
] as const) test(`GNU ERE ${pattern} / ${subject}`, async () => {
  for (let run = 0; run < 2; run++) {
    const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
    const program = await compileEre(pattern, ledger);
    const result = await matchEre(program, subject, ledger);
    assert.equal(result.values[0], expected);
    const prepare = await prepareUtf8EreSubject(new TextEncoder().encode(subject), ledger);
    const span = await prepare(program)(0);
    assert.equal(span && subject.slice(span.start, span.end), expected);
    if (pattern.includes("\\1")) assert.equal(canFastSyncEreProgram(program), false);
  }
});

test("backreferences retain work limits and cancellation", async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity }, { work: 2000 });
  const program = await compileEre(String.raw`(a+)b\1`, ledger);
  await assert.rejects(matchEre(program, "a".repeat(100), ledger), /work/);
  const controller = new AbortController();
  controller.abort(new Error("cancel matching"));
  await assert.rejects(matchEre(program, "aa", ledger, controller.signal), /cancel matching/);
});

for (const pattern of [String.raw`\1(a)`, String.raw`(a\1)`, "[[.ab.]]", "[[=ab=]]"]) {
  test(`reject malformed GNU ERE ${pattern}`, async () => {
    const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
    await assert.rejects(compileEre(pattern, ledger));
  });
}

test("quoted group contents cannot become a noncapturing group marker", async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  const program = await compileEre([{ text: "(", literal: false }, { text: "?:a", literal: true }, { text: ")", literal: false }], ledger);
  const result = await matchEre(program, "?:a", ledger);
  assert.deepEqual(result.values, ["?:a", "?:a"]);
});

test("ERE rejects noncapturing groups unless internal matching explicitly enables them", async () => {
  const limits = { maxExpansionBytes: Infinity, maxExpansionFields: Infinity };
  const pattern = "^(?:foo)(bar)$";
  await assert.rejects(compileEre(pattern, new EreLedger(limits)), /extended group syntax/);
  const ledger = new EreLedger(limits);
  const program = await compileEre(pattern, ledger, undefined, false, undefined, false, true);
  assert.deepEqual((await matchEre(program, "foobar", ledger)).values, ["foobar", "bar"]);
  assert.equal(tryCompileEreSync(pattern, new EreLedger(limits)), undefined);
  await assert.rejects(compileEre(pattern, new EreLedger(limits)), /extended group syntax/);
});
