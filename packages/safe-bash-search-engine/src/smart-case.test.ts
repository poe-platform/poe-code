import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "rg", fixed: false, caseMode: "smart", whole: false, word: false, nullData: false, binaryText: true } as const;
const input = new TextEncoder().encode("FOO foo BAR bar É é");

// Recorded ripgrep 16.0.0 matches, with UTF-8 byte offsets.
for (const fixed of [false, true]) {
  for (const [patterns, expected] of [
    [["foo", "BAR"], [[4, 7], [8, 11]]],
    [["BAR", "foo"], [[4, 7], [8, 11]]],
    [["é", "BAR"], [[8, 11], [19, 21]]],
    [["foo", "É"], [[4, 7], [16, 18]]],
    [["foo", "bar"], [[0, 3], [4, 7], [8, 11], [12, 15]]],
    [["FOO", "BAR"], [[0, 3], [8, 11]]],
  ] as const) {
    test(`combined smart case: fixed=${fixed}, ${patterns.join(" | ")}`, () => {
      const prepared = prepareErgonomicRegex(patterns, { ...config, fixed });
      if (prepared.mode !== "vm") assert.fail("expected text VM");
      assert.deepEqual(prepared.vm.matchBytes(input, true).map(({ start, end }) => [start, end]), expected);
    });
  }
  for (const caseMode of ["sensitive", "insensitive"] as const) {
    test(`explicit ${caseMode} overrides smart case: fixed=${fixed}`, () => {
      const prepared = prepareErgonomicRegex(["foo", "BAR"], { ...config, fixed, caseMode });
      if (prepared.mode !== "vm") assert.fail("expected text VM");
      assert.deepEqual(prepared.vm.matchBytes(input, true).map(({ start, end }) => [start, end]),
        caseMode === "sensitive" ? [[4, 7], [8, 11]] : [[0, 3], [4, 7], [8, 11], [12, 15]]);
    });
  }
}

for (const [patterns, expected] of [
  [["foo|BAR"], [[4, 7], [8, 11]]],
  [["(?i:foo)", "BAR"], [[0, 3], [4, 7], [8, 11]]],
  [["(?-i:foo)", "bar"], [[4, 7], [8, 11], [12, 15]]],
  [["foo", "(?i:BAR)"], [[4, 7], [8, 11], [12, 15]]],
  [["foo", "[B]AR"], [[4, 7], [8, 11]]],
  [["foo", String.raw`\x{C9}`], [[4, 7], [16, 18]]],
  [["foo", String.raw`\p{Greek}`], [[0, 3], [4, 7]]],
  [["foo", String.raw`\p{Lu}+`], [[0, 3], [4, 7], [8, 11], [12, 15], [16, 18], [19, 21]]],
  [["foo", String.raw`\x{E9}`], [[0, 3], [4, 7], [16, 18], [19, 21]]],
  [["foo", "(?x) bar # UPPERCASE COMMENT\n"], [[0, 3], [4, 7], [8, 11], [12, 15]]],
] as const) {
  test(`combined smart case preserves regex syntax: ${patterns.join(" | ")}`, () => {
    const prepared = prepareErgonomicRegex(patterns, config);
    if (prepared.mode !== "vm") assert.fail("expected text VM");
    assert.deepEqual(prepared.vm.matchBytes(input, true).map(({ start, end }) => [start, end]), expected);
  });
}

test("combined smart case preserves capture offsets when reparsing", () => {
  const prepared = prepareErgonomicRegex(["(?<first>foo)", "(?<second>bar)"], { ...config, captures: true });
  if (prepared.mode !== "vm") assert.fail("expected text VM");
  const matches = prepared.vm.matchBytes(input, true);
  assert.deepEqual(matches.map(({ start, end }) => [start, end]), [[0, 3], [4, 7], [8, 11], [12, 15]]);
  assert.deepEqual(matches[0]!.captures!.get("first"), { start: 0, end: 3 });
  assert.deepEqual(matches[2]!.captures!.get("second"), { start: 8, end: 11 });
  assert.deepEqual(matches[2]!.captures!.get(2), { start: 8, end: 11 });
});
