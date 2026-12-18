import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "grep", extended: true, perl: true, fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false, forceVm: true } as const;

// Recorded GNU grep 3.11 -oP results; no native process runs in this suite.
for (const [pattern, input, expected] of [
  ["(?>a|ab)c", "abc ac", ["ac"]],
  ["(?:a|ab)c", "abc ac", ["abc", "ac"]],
  ["(?>a*)a", "aaa", []],
  ["(?>a|ab)c|abc", "abc", ["abc"]],
  ["(?i:a)(?-i:b)(?>c)", "Abc ABc", ["Abc"]],
  ["(?i)(?>é)é", "Éé", ["Éé"]],
  ["(?>a?)*b", "b aab", ["b", "aab"]],
  ["a*+a", "aaa", []],
  ["a++a", "aa", []],
  ["a+a", "aa", ["aa"]],
  ["a++b", "aab", ["aab"]],
  ["(?>a(?>b|bc)|ab)c", "abc abcc", ["abc", "abc"]],
  ["(a)?(?(1)b|c)", "ab c ac", ["ab", "c", "c"]],
  ["(?<x>a)?(?(x)b|c)", "ab c", ["ab", "c"]],
  ["(?(?=a)ab|c)", "ab ac c", ["ab", "c", "c"]],
  ["(?(?!a)c|ab)", "ab c", ["ab", "c"]],
  ["()(?(1)a|b)", "ab", ["a"]],
  ["(?(?=(a))a|b)", "ab", ["a", "b"]],
  ["(a)(?1)", "aa ab", ["aa"]],
  ["(?1)(a)", "aa", ["aa"]],
  ["(?<x>a|ab)(?&x)c", "aabc", ["aabc"]],
  ["(?<x>a)(?P>x)", "aa", ["aa"]],
  ["(a)(?-1)", "aa", ["aa"]],
  ["(?+1)(a)", "aa", ["aa"]],
  ["(?(DEFINE)(?<x>a+))(?&x)b", "aaab", ["aaab"]],
  [String.raw`(?<p>\((?:[^()]|(?&p))*\))`, "(a(b)c) ()", ["(a(b)c)", "()"]],
  ["(?<x>a(?:(?=(?&x))(?&x))?b)", "aabb", ["aabb"]],
  ["(?(DEFINE)(?<a>(?>a|ab)))(?&a)c", "abc ac", ["ac"]],
  ["(a)(?1)(?(1)b|c)", "aab aac", ["aab"]],
  ["a(?R)?b", "aaabbb ab", ["aaabbb", "ab"]],
  ["(?<=a|bb)c", "ac bbc cc", ["c", "c"]],
  ["(?<!a|bb)c", "ac bbc cc", ["c", "c"]],
  ["(?<=🦊|猫猫)c", "🦊c 猫猫c", ["c", "c"]],
  [String.raw`(?>(a|ab))\1`, "aa abab", ["aa"]],
  [String.raw`(a)(?=\1)\1`, "aa ab", ["aa"]],
] as const) {
  test(`Perl groups: ${pattern} on ${input}`, () => {
    const prepared = prepareErgonomicRegex([pattern], config);
    assert.equal(prepared.mode, "vm");
    if (prepared.mode !== "vm") return;
    const bytes = new TextEncoder().encode(input);
    assert.deepEqual(prepared.vm.matchBytes(bytes, true).map(match => new TextDecoder().decode(bytes.subarray(match.start, match.end))), expected);
  });
}

for (const pattern of ["(?2)(a)", "(?&missing)", "(a)(?(2)b|c)", "(?(1)a|b|c)(a)", "(?<=a*)b"]) {
  test(`rejects invalid or unbounded Perl group ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], config));
  });
}

for (const pattern of ["(?R)", "(?<x>(?=(?&x)))", "(?<x>(?&x))", "(?(DEFINE)(?<x>(a+)+))(?&x)b"]) {
  test(`recursive Perl execution stays bounded: ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern], config);
    if (prepared.mode !== "vm") assert.fail("expected VM");
    assert.throws(() => prepared.vm.matchBytes(new TextEncoder().encode("a".repeat(100)), true), /execution limit|recursion limit/);
  });
}

test("nested repetition compilation is bounded", () => {
  assert.throws(() => prepareErgonomicRegex(["(?>(?:a{1000}){1000})"], config), /compilation limit/);
});

for (const pattern of ["(?>a)", "(a)(?1)", "(a)(?(1)b|c)"]) {
  test(`Perl group syntax stays rejected outside Perl mode: ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], { ...config, perl: false }), /unsupported ERE group syntax/);
  });
}
