import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "grep", extended: true, fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false, forceVm: true } as const;

for (const [pattern, input, expected] of [
  ["[[.a.]]", "aé", ["a"]],
  ["[[=é=]]", "aé", ["é"]],
  ["[[:alpha:]]", "1a", ["a"]],
  ["a{1000}", "a".repeat(1001), ["a".repeat(1000)]],
  ["a{1001}", "a".repeat(1001), ["a".repeat(1001)]],
  ["a{1001}", "a".repeat(1000), []],
] as const) {
  test(`grep wider syntax ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern], config);
    if (prepared.mode !== "vm") assert.fail("expected VM");
    const bytes = new TextEncoder().encode(input);
    assert.deepEqual(prepared.vm.matchBytes(bytes, true).map(({ start, end }) => new TextDecoder().decode(bytes.subarray(start, end))), expected);
  });
}

for (const [pattern, input, expected] of [
  ["(?x)a # comment\n b", "ab a b", ["ab"]],
  ["(?x)[ a]b", " b ab", [" b", "ab"]],
  ["(?x:a b) c", "ab c abc", ["ab c"]],
  ["(?x)a(?-x: )b", "a b ab", ["a b"]],
  [String.raw`(?x)a\ b`, "a b ab", ["a b"]],
  ["(?x)a b", "a b ab", ["a b"]],
  ["(?U)a+", "aaa", ["a", "a", "a"]],
  ["(?U)a+?", "aaa", ["aaa"]],
  ["(?U:a+)a+", "aaaa", ["aaaa"]],
  ["(?n)(a)(?<b>b)\\1", "abb aba", ["abb"]],
  ["(?n:(a))(?-n:(b))\\1", "abb aba", ["abb"]],
  ["(?<=a{1,2})b", "b ab aab", ["b", "b"]],
  ["(?<!a{1,2})b", "b ab aab cb", ["b", "b"]],
  ["(?<=(?:a|bc))d", "ad bcd cd", ["d", "d"]],
  ["(?<=a|bc)d", "ad bcd cd", ["d", "d"]],
  ["(?<=é{1,2})b", "b éb ééb", ["b", "b"]],
  ["(?<=a{0,2})b", "b ab aab", ["b", "b", "b"]],
] as const) {
  test(`Perl wider syntax ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern], { ...config, perl: true });
    if (prepared.mode !== "vm") assert.fail("expected VM");
    const bytes = new TextEncoder().encode(input);
    assert.deepEqual(prepared.vm.matchBytes(bytes, true).map(({ start, end }) => new TextDecoder().decode(bytes.subarray(start, end))), expected);
  });
}

test("variable lookbehind retains greedy captures and byte offsets", () => {
  const prepared = prepareErgonomicRegex(["(?<=(é{1,2}))b"], { ...config, perl: true, captures: true });
  if (prepared.mode !== "vm") assert.fail("expected VM");
  assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("ééb"), false), [
    { start: 4, end: 5, captures: new Map([[1, { start: 0, end: 4 }]]) },
  ]);
});

for (const pattern of ["(?<=a*)b", "(?<=a{1,256})b"]) {
  test(`Perl lookbehind remains bounded: ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], { ...config, perl: true }), /lookbehind/);
  });
}

for (const pattern of ["(?:a{1000}){1000}", "(?:a{0}){1000000}"]) {
  test(`compilation work stays bounded: ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], config), /compilation limit/);
  });
}

test("nested assertions share the compilation work budget", () => {
  const prepared = prepareErgonomicRegex(["(?=(?:a{0}){60000})(?=(?:b{0}){60000})c"], { ...config, perl: true });
  if (prepared.mode !== "vm") assert.fail("expected VM");
  assert.throws(() => prepared.vm.matchBytes(new TextEncoder().encode("c"), false), /compilation limit/);
});

for (const profile of [{ kind: "grep", extended: false }, { kind: "rg" }, { kind: "grep", perl: true }] as const) {
  test(`large repeats use the bounded VM: ${JSON.stringify(profile)}`, () => {
    const pattern = "extended" in profile ? String.raw`a\{1001\}` : "a{1001}";
    const prepared = prepareErgonomicRegex([pattern], { ...config, ...profile, forceVm: false });
    if (prepared.mode !== "vm") assert.fail("expected budgeted VM");
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("a".repeat(1001)), false).map(({ start, end }) => ({ start, end })), [{ start: 0, end: 1001 }]);
  });
}

test("fixed-width lookbehind remains valid above the variable-width limit", () => {
  const prepared = prepareErgonomicRegex(["(?<=a{256})b"], { ...config, perl: true });
  if (prepared.mode !== "vm") assert.fail("expected VM");
  assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("a".repeat(256) + "b"), false), [{ start: 256, end: 257 }]);
});
