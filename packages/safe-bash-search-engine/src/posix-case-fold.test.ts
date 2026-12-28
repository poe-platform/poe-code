import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

// Recorded with ripgrep 16.0.0; POSIX membership stays ASCII under Unicode folding.
const input = "K K k ſ S s É é 1 _";
const bytes = new TextEncoder().encode(input);
for (const [name, sensitive, folded, asciiOnly] of [
  ["lower", [[[6, 7], [13, 14]], [[0, 6], [7, 13], [14, 24]]], [[[0, 3], [4, 5], [6, 7], [8, 10], [11, 12], [13, 14]], [[3, 4], [5, 6], [7, 8], [10, 11], [12, 13], [14, 24]]], [[[4, 5], [6, 7], [11, 12], [13, 14]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 24]]]],
  ["upper", [[[4, 5], [11, 12]], [[0, 4], [5, 11], [12, 24]]], [[[0, 3], [4, 5], [6, 7], [8, 10], [11, 12], [13, 14]], [[3, 4], [5, 6], [7, 8], [10, 11], [12, 13], [14, 24]]], [[[4, 5], [6, 7], [11, 12], [13, 14]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 24]]]],
  ["alpha", [[[4, 5], [6, 7], [11, 12], [13, 14]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 24]]], [[[0, 3], [4, 5], [6, 7], [8, 10], [11, 12], [13, 14]], [[3, 4], [5, 6], [7, 8], [10, 11], [12, 13], [14, 24]]], [[[4, 5], [6, 7], [11, 12], [13, 14]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 24]]]],
  ["alnum", [[[4, 5], [6, 7], [11, 12], [13, 14], [21, 22]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 21], [22, 24]]], [[[0, 3], [4, 5], [6, 7], [8, 10], [11, 12], [13, 14], [21, 22]], [[3, 4], [5, 6], [7, 8], [10, 11], [12, 13], [14, 21], [22, 24]]], [[[4, 5], [6, 7], [11, 12], [13, 14], [21, 22]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 21], [22, 24]]]],
  ["ascii", [[[3, 8], [10, 15], [17, 18], [20, 24]], [[0, 3], [8, 10], [15, 17], [18, 20]]], [[[0, 15], [17, 18], [20, 24]], [[15, 17], [18, 20]]], [[[3, 8], [10, 15], [17, 18], [20, 24]], [[0, 3], [8, 10], [15, 17], [18, 20]]]],
  ["graph", [[[4, 5], [6, 7], [11, 12], [13, 14], [21, 22], [23, 24]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 21], [22, 23]]], [[[0, 3], [4, 5], [6, 7], [8, 10], [11, 12], [13, 14], [21, 22], [23, 24]], [[3, 4], [5, 6], [7, 8], [10, 11], [12, 13], [14, 21], [22, 23]]], [[[4, 5], [6, 7], [11, 12], [13, 14], [21, 22], [23, 24]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 21], [22, 23]]]],
  ["print", [[[3, 8], [10, 15], [17, 18], [20, 24]], [[0, 3], [8, 10], [15, 17], [18, 20]]], [[[0, 15], [17, 18], [20, 24]], [[15, 17], [18, 20]]], [[[3, 8], [10, 15], [17, 18], [20, 24]], [[0, 3], [8, 10], [15, 17], [18, 20]]]],
  ["word", [[[4, 5], [6, 7], [11, 12], [13, 14], [21, 22], [23, 24]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 21], [22, 23]]], [[[0, 3], [4, 5], [6, 7], [8, 10], [11, 12], [13, 14], [21, 22], [23, 24]], [[3, 4], [5, 6], [7, 8], [10, 11], [12, 13], [14, 21], [22, 23]]], [[[4, 5], [6, 7], [11, 12], [13, 14], [21, 22], [23, 24]], [[0, 4], [5, 6], [7, 11], [12, 13], [14, 21], [22, 23]]]],
  ["digit", [[[21, 22]], [[0, 21], [22, 24]]], [[[21, 22]], [[0, 21], [22, 24]]], [[[21, 22]], [[0, 21], [22, 24]]]],
  ["xdigit", [[[21, 22]], [[0, 21], [22, 24]]], [[[21, 22]], [[0, 21], [22, 24]]], [[[21, 22]], [[0, 21], [22, 24]]]],
] as const) {
  for (const [mode, prefix, expected] of [
    ["sensitive", "", sensitive],
    ["insensitive", "", folded],
    ["inline", "(?i)", folded],
    ["ascii-only", "(?i-u)", asciiOnly],
  ] as const) {
    for (const negated of [false, true]) {
      const pattern = `${prefix}[${negated ? "^" : ""}[:${name}:]]+`;
      test(`rg POSIX ${name} ${mode} negated=${negated}`, () => {
        const prepared = prepareErgonomicRegex([pattern], {
          kind: "rg", fixed: false, caseMode: mode === "insensitive" ? "insensitive" : "sensitive",
          whole: false, word: false, nullData: false, binaryText: true,
        });
        if (prepared.mode !== "vm") assert.fail("expected VM matcher");
        assert.deepEqual(prepared.vm.matchBytes(bytes, true).map(({ start, end }) => [start, end]), expected[negated ? 1 : 0]);
      });
    }
  }
}

for (const [pattern, expected] of [
  ["(?i)[[:alpha:]&&[kſ]]+", "KKkſSs"],
  ["(?i)[[:alpha:]--[kſ]]+", ""],
  ["(?i)[[:alpha:]~~[a-z]]+", ""],
  ["(?i)[[:alpha:]&&[^kſ]]+", ""],
] as const) {
  test(`rg folds POSIX classes before set operations: ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern], {
      kind: "rg", fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false,
    });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.equal(prepared.vm.matchBytes(bytes, true)
      .map(({ start, end }) => new TextDecoder().decode(bytes.subarray(start, end))).join(""), expected);
  });
}

for (const [name, expected] of [["alpha", "KKkſSsÉé"], ["graph", "KkSs1_"]] as const) {
  test(`grep retains its locale POSIX ${name} profile when ignoring case`, () => {
    const prepared = prepareErgonomicRegex([`[[:${name}:]]+`], {
      kind: "grep", extended: true, fixed: false, caseMode: "insensitive",
      whole: false, word: false, nullData: false, forceVm: true,
    });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.equal(prepared.vm.matchBytes(bytes, true)
      .map(({ start, end }) => new TextDecoder().decode(bytes.subarray(start, end))).join(""), expected);
  });
}
