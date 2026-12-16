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

// Recorded GNU grep 3.11 BRE results; the VM must retain capture numbering.
for (const [pattern, input, expected] of [
  [String.raw`\(a\)\1`, "aa ab", ["aa"]],
  [String.raw`\(a\|aa\)\1`, "aaaa", ["aaaa"]],
  [String.raw`\(a\(b\)\)\2\1`, "abbab", ["abbab"]],
  [String.raw`\(a\)\?b\1`, "b aba", ["aba"]],
  [String.raw`\(\)\1a`, "a", ["a"]],
  [String.raw`\(a\)\10`, "aa0", ["aa0"]],
  [String.raw`\(a\)\1`, "ab", []],
] as const) test(`GNU BRE reference: ${pattern} on ${input}`, () => {
  const prepared = prepareErgonomicRegex([pattern], {
    kind: "grep", extended: false, fixed: false, caseMode: "sensitive",
    whole: false, word: false, nullData: false,
  });
  if (prepared.mode !== "vm") assert.fail("expected capture VM");
  assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode(input), true)
    .map(match => input.slice(match.start, match.end)), expected);
});

for (const pattern of [String.raw`\1\(a\)`, String.raw`\(a\1\)`, String.raw`\(a\)\2`]) {
  test(`reject invalid BRE reference ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], {
      kind: "grep", extended: false, fixed: false, caseMode: "sensitive",
      whole: false, word: false, nullData: false,
    }), /backreference/);
  });
}

for (const patterns of [
  [String.raw`\(a\)\1`, String.raw`\(b\)\1`],
  [String.raw`(a)\1`, String.raw`(b)\1`],
]) test(`GNU grep numbers captures within each pattern: ${patterns.join(" | ")}`, () => {
  const prepared = prepareErgonomicRegex(patterns, {
    kind: "grep", extended: !patterns[0]!.startsWith("\\("), fixed: false,
    caseMode: "sensitive", whole: false, word: false, nullData: false,
  });
  if (prepared.mode !== "vm") assert.fail("expected capture VM");
  assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("aa bb ab"), true)
    .map(({ start, end }) => [start, end]), [[0, 2], [3, 5]]);
});
