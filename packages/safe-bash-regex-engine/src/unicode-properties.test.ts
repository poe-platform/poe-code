import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";

const budget = { step() {}, async checkpoint() {}, maxBufferBytes: 65536 };

// Rust regex-syntax 0.8.10: Age includes characters assigned in that version
// or earlier; symbolic property names ignore ASCII case, whitespace, '-' and '_'.
for (const [source, input, expected] of [
  ["\\p{age=3.0}+", "😀AǶ", "AǶ"],
  ["\\p{age:V3_0}+", "😀AǶ", "AǶ"],
  ["\\p{age=2.1}+", "Ƕ€", "€"],
  ["\\P{age=3.0}+", "AǶ😀", "😀"],
  ["\\p{age=3.0}", "\u0378", undefined],
  ["\\p{lowercaseletter}+", "Aαz1", "αz"],
  ["\\p{gc:Ll}+", "Aαz1", "αz"],
  ["\\p{ general-category = LOWERCASE LETTER }+", "Aαz1", "αz"],
  ["\\p{gc=ll}+", "Aαz1", "αz"],
  ["\\p{Ll}+", "Aαz1", "αz"],
  ["\\p{sc=olditalic}+", "A𐌀", "𐌀"],
  ["\\p{whitespace}+", "A \tB", " \t"],
  ["\\p{sc}", "$A", "$"],
  ["(?i)\\p{lowercaseletter}+", "ΑZ1", "ΑZ"],
  ["[\\p{age=3.0}&&\\p{gc:Ll}]+", "😀Aαz1", "αz"],
] as const) {
  test(`Rust Unicode property ${source}`, async () => {
    assert.equal((await new Pattern(source, true, false, "rust").find(input, budget))?.groups[0], expected);
  });
}

for (const source of ["\\p{age=3.3}", "\\p{age=99.0}", "\\p{gc:missing}", "\\p{gc:Ll:Lu}"]) {
  test(`rejects unknown Unicode property ${source}`, () => {
    assert.throws(() => new Pattern(source, true, false, "rust"), /Regex error/u);
  });
}
