import assert from "node:assert/strict";
import { test } from "vitest";
import { compilePythonSearch, CsvkitBlocked } from "./python-regex.js";
import reference from "../../../docs/csvkit/python-regex-reference.json" with { type: "json" };

test("replays the frozen Unicode character-name observation and literal controls", () => {
  const item = reference.cases[47]!;
  const search = compilePythonSearch(item.pattern, () => {}, 10_000, () => {});
  assert.deepEqual(item.texts.map(search), item.reference.matches);
  for (const pattern of [item.pattern, "a", String.raw`\x61`]) {
    const control = compilePythonSearch(pattern, () => {}, 10_000, () => {});
    assert.deepEqual(["a", "b", ""].map(control), [true, false, false]);
  }
});

for (const [name, value] of [
  ["latin small letter a", "a"], ["GREEK SMALL LETTER ALPHA", "α"],
  ["GRINNING FACE", "😀"], ["NULL", "\0"], ["BOM", "\ufeff"],
  ["HANGUL SYLLABLE GAG", "각"], ["HANGUL SYLLABLE HIH", "힣"],
  ["CJK UNIFIED IDEOGRAPH-4E00", "一"], ["CJK UNIFIED IDEOGRAPH-04E00", "一"], ["CJK UNIFIED IDEOGRAPH-323AF", "\u{323af}"],
  ["EGYPTIAN HIEROGLYPH-13460", "\u{13460}"], ["KIRAT RAI VOWEL SIGN AA", "\u{16d63}"]
]) test(`Unicode 16 name ${name} works in literals and sets`, () => {
  for (const pattern of [`^\\N{${name}}$`, `^[\\N{${name}}]$`]) {
    const search = compilePythonSearch(pattern, () => {}, 10_000, () => {});
    assert.deepEqual([value!, "!", ""].map(search), [true, false, false]);
  }
});

test("named escapes preserve flags and code-point widths", () => {
  for (const [pattern, text] of [
    [String.raw`(?i)^\N{LATIN SMALL LETTER A}$`, "A"],
    [String.raw`(?x)^\N{LATIN SMALL LETTER A}$`, "a"],
    [String.raw`(?a)^\N{GREEK SMALL LETTER ALPHA}$`, "α"],
    [String.raw`(?<=\N{GRINNING FACE})b`, "😀b"]
  ]) assert.equal(compilePythonSearch(pattern!, () => {}, 10_000, () => {})(text!), true);
});

test("unknown, malformed, sequence and out-of-profile names never become literals", () => {
  for (const pattern of [String.raw`\N`, String.raw`\Na`, String.raw`\N{}`, String.raw`\N{NULL`,
    ...["LATIN SMALL LETTER ſ", "NOT A CHARACTER", "LATIN SMALL LETTER A ", "LATIN_SMALL_LETTER_A", "constructor", "__proto__",
      "hangul syllable gag", "cjk unified ideograph-4e00", "CJK UNIFIED IDEOGRAPH-004E00",
      "CJK UNIFIED IDEOGRAPH-323B0", "TANGUT IDEOGRAPH-17000", "KEYCAP DIGIT ONE", "SIDETIC LETTER N01"]
      .map(name => `\\N{${name}}`)]) {
    assert.throws(() => compilePythonSearch(pattern, () => {}, 10_000, () => {}), CsvkitBlocked, pattern);
  }
});

test("named escapes charge compile work and retention and preserve cancellation", () => {
  const pattern = String.raw`\N{LATIN SMALL LETTER A}`;
  assert.throws(() => compilePythonSearch(pattern, () => {}, 10, () => {}), /work budget/);
  let retained = 0;
  assert.throws(() => compilePythonSearch(pattern, () => {}, Infinity, bytes => {
    retained += bytes;
    if (retained > 64 + pattern.length * 8 + 128) throw new Error("retention exhausted");
  }), /retention exhausted/);
  const limited = compilePythonSearch(pattern, () => {}, 100, () => {});
  assert.equal(limited("a"), true);
  assert.throws(() => limited("b".repeat(100)), /work budget/);
  const reason = new Error("caller exhausted");
  assert.throws(() => compilePythonSearch(pattern, () => { throw reason; }, Infinity, () => {}), error => error === reason);
  assert.throws(() => compilePythonSearch(pattern, () => {}, Infinity, () => { throw reason; }), error => error === reason);
  for (const resource of ["work", "memory"] as const) {
    let exhausted = false;
    const check = () => { if (exhausted) throw reason; };
    const search = compilePythonSearch(pattern, resource === "work" ? check : () => {}, Infinity,
      resource === "memory" ? check : () => {});
    assert.equal(search("a"), true);
    exhausted = true;
    assert.throws(() => search("a"), error => error === reason);
  }
});
