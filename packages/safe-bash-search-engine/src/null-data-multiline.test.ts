import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

for (const pattern of ["a.b", String.raw`a\x00b`, String.raw`a[\x00]b`, "a\0b", "a[\0-\t]b", "a[[:cntrl:]]b", "a[^x]b", "(?s)a.b"]) {
  test(`rg multiline retains NUL separators for ${JSON.stringify(pattern)}`, () => {
    const prepared = prepareErgonomicRegex([pattern], {
      kind: "rg", fixed: false, caseMode: "sensitive", whole: false,
      word: false, nullData: true, multiline: true,
    });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.equal(prepared.crossLine, true);
    assert.deepEqual(prepared.vm.matchBytes(Buffer.from("a\0b\0"), true), [{ start: 0, end: 3 }]);
  });
}

