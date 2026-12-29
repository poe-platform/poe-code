import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

for (const pattern of [String.raw`a\nb`, String.raw`a[\n]b`]) {
  for (const multiline of [false, true]) {
    test(`rg NUL records admit LF escape ${pattern}: multiline=${multiline}`, () => {
      const prepared = prepareErgonomicRegex([pattern], {
        kind: "rg", nullData: true, multiline, fixed: false,
        caseMode: "sensitive", whole: false, word: false,
      });
      if (prepared.mode !== "vm") assert.fail("expected VM matcher");
      assert.equal(prepared.crossLine, multiline);
      assert.deepEqual(prepared.vm.matchBytes(Buffer.from("a\nb"), true), [{ start: 0, end: 3 }]);
      assert.deepEqual(prepared.vm.matchBytes(Buffer.from("ab"), true), []);
    });
  }
  test(`rg line records still require multiline for ${pattern}`, () => {
    assert.throws(() => prepareErgonomicRegex([pattern], {
      kind: "rg", nullData: false, fixed: false,
      caseMode: "sensitive", whole: false, word: false,
    }), /escape without --multiline/u);
  });
}

// grep BRE/ERE treats LF as data in NUL-delimited records; Perl and rg
// require dotall independently of the record delimiter.
for (const kind of ["grep", "rg"] as const) {
  for (const perl of [false, true]) {
    for (const extended of [false, true]) {
      for (const nullData of [false, true]) {
        test(`${kind} dot: perl=${perl} extended=${extended} nullData=${nullData}`, () => {
          const prepared = prepareErgonomicRegex(["a.b"], {
            kind, perl, extended, nullData, fixed: false, forceVm: true,
            caseMode: "sensitive", whole: false, word: false,
          });
          if (prepared.mode !== "vm") assert.fail("expected VM matcher");
          assert.deepEqual(prepared.vm.matchBytes(Buffer.from("a\nb"), true),
            kind === "grep" && !perl && nullData ? [{ start: 0, end: 3 }] : []);
          assert.deepEqual(prepared.vm.matchBytes(Buffer.from("axb"), true), [{ start: 0, end: 3 }]);
        });
      }
    }
  }
}
