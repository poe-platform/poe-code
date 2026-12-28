import assert from "node:assert/strict";
import test from "node:test";
import { EreLedger } from "./ere/limits.js";
import { compileEre, compileEreBytes } from "./ere/syntax.js";
import { matchEre, matchEreBytes } from "./ere/matcher.js";

// GNU's titlecase classes differ from Unicode Uppercase/Lowercase properties.
for (const [subject, upper, lower] of [
  ["ǅ", true, true], ["ǈ", true, true], ["ǋ", true, true], ["ǲ", true, true],
  ["ᾈ", true, false], ["ᾼ", true, false], ["ῌ", true, false], ["ῼ", true, false],
  ["Ǆ", true, false], ["ǆ", false, true], ["ᾀ", false, true],
] as const) {
  test(`GNU ERE titlecase classes for ${subject}`, async () => {
    for (const [name, member] of [["upper", upper], ["lower", lower]] as const) {
      for (const negate of [false, true]) {
        const source = `^[${negate ? "^" : ""}[:${name}:]]$`;
        const ledger = new EreLedger({ maxExpansionBytes: 10000, maxExpansionFields: 100 });
        const profile = { ranges: true, classes: true, unicode: true };
        const program = await compileEre(source, ledger, undefined, false, profile, true);
        assert.equal((await matchEre(program, subject, ledger)).matched, negate ? !member : member);
        const bytes = new TextEncoder();
        const byteProgram = await compileEreBytes(bytes.encode(source), ledger, undefined, false, profile);
        assert.equal((await matchEreBytes(byteProgram, bytes.encode(subject), ledger)).matched, negate ? !member : member);
      }
    }
  });
}
