import assert from "node:assert/strict";
import { test } from "vitest";
import { compilePythonSearch, CsvkitBlocked } from "./python-regex.js";

// Python re.search membership, including controls for capture restoration and flag scope.
const cases: readonly (readonly [string, string, boolean])[] = [
  ["^(?P<word>é+)-(?P=word)$", "éé-éé", true],
  ["^(?P<word>é+)-(?P=word)$", "éé-é", false],
  ["(?i)é", "É", true], ["(?i)é", "e", false],
  ["(?i)[a-z]+", "abc", true], ["(?i)[a-z]+", "123", false],
  ["^\\w+$", "é²_α١", true], ["^\\w+$", "e\u0301", false],
  ["(?a)^\\w+$", "é", false], ["(?a)^\\w+$", "abc_2", true],
  ["(?i)^[é-ê]+$", "ÉÊ", true], ["(?i)^[é-ê]+$", "Ë", false],
  ["(?i)^[a-z]+$", "İıſK", true], ["(?ai)^[a-z]+$", "İıſK", false],
  ["(?i)^σ$", "ς", true], ["(?i)^ß$", "SS", false],
  ["(?i)^ß$", "ẞ", true], ["(?i)[ΐ]", "ΐ", true],
  ["(?i)[ς-ς]+", "Σ", true], ["(?i)[İ-İ]+", "i", true],
  ["(?i)[0-9A-z]+", "7_", true],
  ["(?i)[İ-İ]+", "ı", true], ["(?i)[ǅ-ǈ]+", "ǆ", true],
  ["(?i)[Ω-Å]+", "ω", true], ["(?i)[ᾈ-ᾉ]+", "ᾀ", true],
  ["(?i:a)(?-i:b)", "Ab", true], ["(?i:a)(?-i:b)", "AB", false],
  ["(?i:a)b", "aB", false], ["(?i:a)b", "Ab", true],
  ["(?a:\\w)(?u:\\w)", "aé", true], ["(?a:\\w)(?u:\\w)", "éé", false],
  ["(?s:.)(?-s:.)", "\na", true], ["(?s:.)(?-s:.)", "a\n", false],
  ["(?m:^a$)\\nb", "x\na\nb", true],
  ["(?x) a # note\n + \\# [ ] b", "aaa# b", true],
  ["(?x:a(?-x: )b)c", "a bc", true], ["(?x:a(?-x: )b)c", "abc", false],
  ["a(?# ignored)b", "ab", true],
  ["^(a|ab)\\1$", "abab", true], ["^(a|ab)\\1$", "aab", false],
  ["^(a)?b\\1$", "b", false], ["^(a?)b\\1$", "b", true],
  ["^(?:(a)|b)+\\1$", "aba", true],
  ["^(?:(a)|b)+\\1$", "abb", false],
  ["^(a+?)\\1$", "aaaa", true],
  ["^(?=(a+))a\\1$", "aaa", false],
  ["^(?=(a+?))a\\1$", "aa", true],
  ["^(?!(a))b\\1$", "b", false],
  ["^(a)(?<=\\1)b$", "ab", true],
  ["^(😀)\\1$", "😀😀", true],
  ["(?i)^(é)\\1$", "éÉ", true],
  // Python backreferences use simple lowercase, not the extra literal equivalences.
  ["(?i)^(s)\\1$", "sſ", false], ["(?i)^(i)\\1$", "iİ", true],
  ["^(a)\\141\\1$", "aaa", true], ["^[\\1]$", "\x01", true],
  ["(?P<é>a)(?P=é)", "aa", true],
  ["^abc$", "abc\n", true], ["\\Aabc\\Z", "abc\n", false]
];
for (const [pattern, input, expected] of cases) test(`Python search ${JSON.stringify([pattern, input])}`, () => {
  assert.equal(compilePythonSearch(pattern, () => {}, 100_000, () => {})(input), expected);
});

test("capture state is fresh for every field and failed alternative", () => {
  const search = compilePythonSearch("^(?:(a)|b)\\1$", () => {}, 100_000, () => {});
  assert.deepEqual(["aa", "ba", "aa", "bb"].map(search), [true, false, true, false]);
});

test("invalid references, group names and flag combinations are refused", () => {
  for (const pattern of ["(a\\1)", "\\1(a)", "(?P=x)(?P<x>a)", "(?P<x>a)(?P<x>b)",
    "(?P<1>a)", "(?i-i:a)", "(?a-u:a)", "(?au:a)", "(?-:a)", "(?i:abc", "(?<= (a)\\1)b"]) {
    assert.throws(() => compilePythonSearch(pattern, () => {}, 100_000, () => {}), CsvkitBlocked, pattern);
  }
});

test("capture backtracking, comparison and allocation remain bounded and cancellable", () => {
  const pattern = "^(a+)\\1$";
  assert.throws(() => compilePythonSearch(pattern, () => {}, 30, () => {})("a".repeat(100)), /work budget/);
  const reason = new Error("cancelled");
  let cancelled = false;
  const search = compilePythonSearch(pattern, () => { if (cancelled) throw reason; }, Infinity, () => {});
  cancelled = true;
  assert.throws(() => search("aaaa"), error => error === reason);
  let retained = 0;
  const limited = compilePythonSearch(pattern, () => {}, Infinity, bytes => {
    retained += bytes;
    if (retained > 2000) throw new Error("retained budget");
  });
  assert.throws(() => limited("a".repeat(100)), /retained budget/);
});


test("unreferenced captures retain bounded endpoint merging for nested repetitions", () => {
  const search = compilePythonSearch("(a+)+$", () => {}, 100_000, () => {});
  assert.equal(search("a".repeat(16) + "!"), false);
  assert.equal(search("aaaa"), true);
});
