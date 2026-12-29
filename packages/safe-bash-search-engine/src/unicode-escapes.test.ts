import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "rg", fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false } as const;

// Recorded ripgrep 15.2.0 results; match positions are UTF-8 byte offsets.
for (const escape of [String.raw`\u00E9`, String.raw`\u{E9}`, String.raw`\U000000E9`, String.raw`\U{E9}`, String.raw`\x{E9}`]) {
  for (const pattern of [escape, `[${escape}]`]) {
    for (const caseMode of ["sensitive", "insensitive", "smart"] as const) {
      test(`rg Unicode escape ${pattern}, ${caseMode}`, () => {
        const prepared = prepareErgonomicRegex([pattern], { ...config, caseMode });
        if (prepared.mode !== "vm") assert.fail("expected VM matcher");
        assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("é É e 🙂 x"), true),
          caseMode === "sensitive" ? [{ start: 0, end: 2 }] : [{ start: 0, end: 2 }, { start: 3, end: 5 }]);
      });
    }
  }
}

for (const [pattern, input, expected] of [
  [String.raw`\U0001F642`, "é 🙂 x", [{ start: 3, end: 7 }]],
  [String.raw`[\u{1F642}]`, "é 🙂 x", [{ start: 3, end: 7 }]],
  [String.raw`[\U{1F642}]`, "é 🙂 x", [{ start: 3, end: 7 }]],
  [String.raw`[\u0061-\U00000063]+`, "abcd", [{ start: 0, end: 3 }]],
  [String.raw`\u00612`, "a2", [{ start: 0, end: 2 }]],
  [String.raw`\U000000612`, "a2", [{ start: 0, end: 2 }]],
  [String.raw`\u{000000000000E9}`, "é", [{ start: 0, end: 2 }]],
  [String.raw`(?x)\u 0 0 E 9`, "é", [{ start: 0, end: 2 }]],
  [String.raw`(?x)[\U{ 1 F 6 4 2 }]`, "🙂", [{ start: 0, end: 4 }]],
] as const) {
  test(`rg scalar escape parsing: ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern], config);
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode(input), true), expected);
  });
}

// Native rg exits 2 for malformed hexadecimal syntax and non-scalar values.
for (const escape of [String.raw`\u`, String.raw`\u0E9`, String.raw`\U00000E9`, String.raw`\u00G9`,
  String.raw`\u{}`, String.raw`\U{E9`, String.raw`\uD800`, String.raw`\U0000DFFF`,
  String.raw`\u{110000}`, String.raw`\U00110000`]) {
  for (const pattern of [escape, `[${escape}]`]) {
    test(`rg rejects invalid scalar escape ${pattern}`, () => {
      assert.throws(() => prepareErgonomicRegex([pattern], config), /hexadecimal escape/u);
    });
  }
}

for (const escape of [String.raw`\u00C9`, String.raw`\U{C9}`]) {
  for (const pattern of [escape, `[${escape}]`]) {
    test(`rg smart case detects uppercase scalar ${pattern}`, () => {
      const prepared = prepareErgonomicRegex([pattern], { ...config, caseMode: "smart" });
      if (prepared.mode !== "vm") assert.fail("expected VM matcher");
      assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("é É"), true), [{ start: 3, end: 5 }]);
    });
  }
}

test("rg scalar escapes retain hexadecimal byte-mode validation", () => {
  for (const pattern of [String.raw`(?-u)\u0061`, String.raw`(?-u)[\U00000061]`]) {
    const prepared = prepareErgonomicRegex([pattern], config);
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(Uint8Array.of(97), true), [{ start: 0, end: 1 }]);
  }
  for (const pattern of [String.raw`(?-u)\u0100`, String.raw`(?-u)[\U{100}]`]) {
    assert.throws(() => prepareErgonomicRegex([pattern], config), /exceeds byte range/u);
  }
});

test("Rust scalar escapes do not change the Perl profile", () => {
  for (const pattern of [String.raw`\u0061`, String.raw`[\U{61}]`]) {
    assert.throws(() => prepareErgonomicRegex([pattern], { ...config, perl: true }), /unsupported regex escape/u);
  }
});
