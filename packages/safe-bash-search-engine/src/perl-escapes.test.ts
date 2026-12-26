import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "grep", fixed: false, extended: true, caseMode: "sensitive", whole: false, word: false, nullData: false, forceVm: true } as const;

for (const pattern of [String.raw`\x`, String.raw`\x6g`, String.raw`\x{}`, String.raw`\x{61`, String.raw`\x{gg}`, String.raw`\x{110000}`, String.raw`[\x{D800}]`]) {
  test(`rg rejects malformed hex escape ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], { ...config, kind: "rg" }), /hexadecimal escape/u);
  });
}

for (const pattern of [String.raw`\x`, String.raw`\x6g`, String.raw`[\xgg]`]) {
  test(`Perl mode rejects malformed hex escape ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], { ...config, perl: true }), /hexadecimal escape/u);
  });
}

for (const [pattern, input] of [[String.raw`\K`, "K"], [String.raw`\x61`, "x61"], [String.raw`\Q.\E`, "Q.E"]]) {
  test(`non-Perl mode preserves escape behavior for ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern!], config);
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode(input), true), [{ start: 0, end: input!.length }]);
  });
}

// PCRE text anchors match the subject boundaries, even with multiline anchors enabled.
for (const [pattern, input, expected] of [
  [String.raw`\Aa\z`, "a", [{ start: 0, end: 1 }]],
  [String.raw`\Aa\z`, "Aaz", []],
  [String.raw`(?m)\Aa`, "b\na", []],
  [String.raw`(?m)a\z`, "a\nb", []],
  [String.raw`\Aa\z`, "a\n", []],
  [String.raw`(?m)^a$`, "b\na\nc", [{ start: 2, end: 3 }]],
] as const) {
  test(`Perl text anchors: ${pattern} on ${JSON.stringify(input)}`, () => {
    const prepared = prepareErgonomicRegex([pattern], { ...config, perl: true, multiline: true });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode(input), true), expected);
    if (pattern.includes("\\A") || pattern.includes("\\z")) assert.equal(prepared.crossLine, true);
  });
}

for (const pattern of [String.raw`a\n`, String.raw`a\nb`, String.raw`a[\n]b`]) {
  for (const multiline of [false, true]) test(`Perl newline escape ${pattern}, multiline=${multiline}`, () => {
    const prepared = prepareErgonomicRegex([pattern], { ...config, perl: true, multiline });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("a"), true), []);
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("a\nb"), true), [{ start: 0, end: pattern === String.raw`a\n` ? 2 : 3 }]);
    assert.equal(prepared.crossLine, multiline);
  });
  test(`rg retains explicit multiline admission for ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], { ...config, kind: "rg", perl: true }), /without --multiline/u);
  });
}
