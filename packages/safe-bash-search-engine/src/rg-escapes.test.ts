import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "rg", fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false } as const;

// Rust regex 1.10.2: text anchors ignore multiline mode; unknown letter escapes fail.
for (const [pattern, input, expected] of [
  [String.raw`\Afoo\z`, "foo", [{ start: 0, end: 3 }]],
  [String.raw`\Afoo\z`, "Afooz", []],
  [String.raw`(?m)\Afoo`, "bar\nfoo", []],
  [String.raw`(?m)foo\z`, "foo\nbar", []],
  [String.raw`\Afoo\z`, "foo\n", []],
  [String.raw`(?m)^foo$`, "bar\nfoo\nbaz", [{ start: 4, end: 7 }]],
  [String.raw`\bfoo\b`, " foo ", [{ start: 1, end: 4 }]],
] as const) {
  test(`rg escape semantics: ${pattern} on ${JSON.stringify(input)}`, () => {
    const prepared = prepareErgonomicRegex([pattern], { ...config, multiline: true });
    assert.equal(prepared.mode, "vm");
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    if (pattern.includes("\\A") || pattern.includes("\\z")) assert.equal(prepared.crossLine, true);
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode(input), true), expected);
  });
}

for (const pattern of [String.raw`\q`, String.raw`[\q]`, String.raw`\Q`, String.raw`[\A]`, String.raw`[\z]`]) {
  test(`rg rejects invalid escape ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], config), /escape/u);
  });
}

for (const [escape, input] of [["a", "\x07"], ["f", "\f"], ["v", "\v"]]) {
  for (const pattern of [`\\${escape}`, `[\\${escape}]`]) {
    test(`rg control escape ${pattern}`, () => {
      const prepared = prepareErgonomicRegex([pattern], { ...config, forceVm: true });
      if (prepared.mode !== "vm") assert.fail("expected VM matcher");
      assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode(input), true), [{ start: 0, end: 1 }]);
    });
  }
}
