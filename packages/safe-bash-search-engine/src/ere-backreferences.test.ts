import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

for (const [pattern, input, expected] of [
  [String.raw`(a)\1`, "aa ab", ["aa"]],
  [String.raw`(a|ab)\1`, "abab", ["abab"]],
  [String.raw`(a+)\1`, "aaaa", ["aaaa"]],
  [String.raw`(ab|a)b\1`, "aba", ["aba"]],
  [String.raw`(🦊)\1`, "🦊🦊", ["🦊🦊"]],
  [String.raw`(a)?b\1`, "b", []],
  [String.raw`()\1a`, "a", ["a"]],
  [String.raw`(a)\1`, "ab", []],
  [String.raw`(a|aa)\1`, "aaaa", ["aaaa"]],
  ["[[.a.]]+", "baa", ["aa"]],
  ["[[=a=]]+", "baa", ["aa"]],
] as const) {
  test(`GNU ERE backreference: ${pattern} on ${input}`, () => {
    const prepared = prepareErgonomicRegex([pattern], {
      kind: "grep", extended: true, fixed: false, caseMode: "sensitive",
      whole: false, word: false, nullData: false,
    });
    assert.equal(prepared.mode, "vm");
    if (prepared.mode !== "vm") return;
    const bytes = new TextEncoder().encode(input);
    const matches = prepared.vm.matchBytes(bytes, true);
    assert.deepEqual(matches.map(match => new TextDecoder().decode(bytes.subarray(match.start, match.end))), expected);
  });
}

test("backreference searches enforce an execution budget", () => {
  const prepared = prepareErgonomicRegex([String.raw`(a+)b\1`], {
    kind: "grep", extended: true, fixed: false, caseMode: "sensitive",
    whole: false, word: false, nullData: false,
  });
  assert.equal(prepared.mode, "vm");
  if (prepared.mode !== "vm") return;
  assert.throws(() => prepared.vm.matchBytes(new TextEncoder().encode("a".repeat(1000)), true), /execution limit exceeded/);
});

for (const pattern of [String.raw`\1(a)`, String.raw`(a\1)`]) test(`reject invalid ERE reference ${pattern}`, () => {
  assert.throws(() => prepareErgonomicRegex([pattern], {
    kind: "grep", extended: true, fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false,
  }), /backreference/);
});
