import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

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
