import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

// Rust regex 1.10.2 syntax: Unicode Perl classes, scoped flags and class algebra.
const config = { kind: "rg", fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false } as const;
for (const [pattern, input, expected] of [
  [String.raw`\d+`, "12 ١٢ 𝟘x", ["12", "١٢", "𝟘"]],
  [String.raw`\D+`, "١x𝟘", ["x"]],
  [String.raw`[\d]+`, "١٢x", ["١٢"]],
  [String.raw`[^\d]+`, "١x𝟘", ["x"]],
  [String.raw`\s+`, "a \u0085\u00a0\u2003\u2028\u2029\u202fb\ufeff", [" \u0085\u00a0\u2003\u2028\u2029\u202f"]],
  [String.raw`\S+`, "a\u0085b\ufeff", ["a", "b\ufeff"]],
  [String.raw`[\s]+`, "x\u2003y", ["\u2003"]],
  [String.raw`[\S]+`, "x\u2003y", ["x", "y"]],
  [String.raw`(?-u:\d+)\d+`, "١٢ 1١", ["1١"]],
  [String.raw`(?-u:\w+)`, "éx ١a", ["x", "a"]],
  [String.raw`(?-u:\b)x(?-u:\b)`, "éxé", ["x"]],
  [String.raw`(?i-u:é+)`, "éé É", ["éé"]],
  ["(?x)a\u2003b", "ab", ["ab"]],
  ["(?x)a{1 # count\n,2}", "aaa", ["aa", "a"]],
  [String.raw`(?x)\x{ 61 }+`, "aa", ["aa"]],
  ["(?x)a{1 # } ignored\n,2}", "aaa", ["aa", "a"]],
  [String.raw`(?x)\p{ Greek }`, "α", ["α"]],
  [String.raw`(?i-u:k)`, "K k K", ["K", "k"]],
  [String.raw`(?i-u:[a-z]+)`, "ABC K ſ", ["ABC"]],
  [String.raw`(?U)a+`, "aaa", ["a", "a", "a"]],
  [String.raw`(?U)a+?`, "aaa", ["aaa"]],
  [String.raw`(?U:a+)a+`, "aaaa", ["aaaa"]],
  ["(?x) a # ignored\n b +", "abbb a b", ["abbb"]],
  [String.raw`(?x:a b)(?-x: c)`, "ab c abc", ["ab c"]],
  [String.raw`(?x)[ a b ]+`, "ab a b", ["ab", "a", "b"]],
  [String.raw`(?x)a\ b\#`, "a b#", ["a b#"]],
  [String.raw`[a-z&&[^aeiou]]+`, "abc def", ["bc", "d", "f"]],
  [String.raw`[a-z--[aeiou]]+`, "abc def", ["bc", "d", "f"]],
  [String.raw`[a-c~~b-d]+`, "abcd", ["a", "d"]],
  [String.raw`[a-w&&[^c-g]z]`, "abchxyz", ["a", "b", "h"]],
  [String.raw`[ab&&bc~~cd]`, "abcd", ["b", "c", "d"]],
  [String.raw`[a[b[c]]]`, "abcd", ["a", "b", "c"]],
  [String.raw`[\p{Greek}&&\p{L}]+`, "αβ 1 Ω", ["αβ", "Ω"]],
  [String.raw`[\d--[0-9]]+`, "12١٢𝟘x", ["١٢𝟘"]],
  [String.raw`(?i)[a-z--k]+`, "AKKz", ["A", "z"]],
  [String.raw`[[:digit:]]+`, "12١٢", ["12"]],
  [String.raw`\w+`, "é١", ["é١"]],
] as const) {
  test(`Rust regex ${pattern} on ${JSON.stringify(input)}`, () => {
    const prepared = prepareErgonomicRegex([pattern], { ...config, forceVm: true });
    if (prepared.mode !== "vm") assert.fail("expected VM");
    const bytes = new TextEncoder().encode(input);
    assert.deepEqual(prepared.vm.matchBytes(bytes, true).map(match => new TextDecoder().decode(bytes.subarray(match.start, match.end))), expected);
  });
}

for (const pattern of [String.raw`\d`, String.raw`[\d]`, String.raw`\s`, String.raw`[\s]`, "[a[b]]", "[a--b]"]) {
  test(`Unicode and class algebra use the bounded VM: ${pattern}`, () => {
    assert.equal(prepareErgonomicRegex([pattern], config).mode, "vm");
  });
}

for (const [pattern, expected] of [
  ["(?mR)^.+$", [[0, 1], [3, 4], [5, 6]]],
  ["(?mR)^", [[0, 0], [3, 3], [5, 5]]],
  ["(?mR)$", [[1, 1], [4, 4], [6, 6]]],
  ["(?R).", [[0, 1], [3, 4], [5, 6]]],
] as const) test(`CRLF mode ${pattern}`, () => {
  const prepared = prepareErgonomicRegex([pattern], { ...config, multiline: true });
  if (prepared.mode !== "vm") assert.fail("expected VM");
  assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("a\r\nb\rc"), true).map(m => [m.start, m.end]), expected);
});

for (const [pattern, expected] of [
  [String.raw`(?-u:\xFF)`, [[2, 3]]],
  [String.raw`(?-u:.)`, [[0, 1], [1, 2], [2, 3], [3, 4]]],
  [String.raw`(?-u:[^a])`, [[0, 1], [1, 2], [2, 3]]],
  [String.raw`(?-u:\xC3\xA9)`, [[0, 2]]],
  [String.raw`(?-u:\xC3).`, []],
  [String.raw`(?-u:\D)`, [[0, 1], [1, 2], [2, 3], [3, 4]]],
] as const) test(`Unicode-disabled byte matching ${pattern}`, () => {
  const prepared = prepareErgonomicRegex([pattern], config);
  if (prepared.mode !== "vm") assert.fail("expected VM");
  assert.deepEqual(prepared.vm.matchBytes(new Uint8Array([0xc3, 0xa9, 0xff, 0x61]), true).map(m => [m.start, m.end]), expected);
});

for (const pattern of [String.raw`(?-u:\p{L})`, String.raw`(?-u:\x{100})`, "(?ii)a", "(?u-u)a"]) {
  test(`reject invalid Rust flags and byte patterns: ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], config));
  });
}

test("nested class syntax stays bounded", () => {
  assert.throws(() => prepareErgonomicRegex(["[".repeat(300) + "a" + "]".repeat(300)], config), /limit/);
});

test("grep retains ASCII digit and space shorthands", () => {
  const prepared = prepareErgonomicRegex([String.raw`\d|\s`], { ...config, kind: "grep", extended: true, forceVm: true });
  if (prepared.mode !== "vm") assert.fail("expected VM");
  assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("١\u0085"), true), []);
});
