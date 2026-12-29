import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

for (const captures of [false, true]) {
  for (const nullData of [false, true]) {
    for (const [pattern, start] of [
      [String.raw`[^/]+\.txt$`, nullData ? 4 : 8],
      [String.raw`[^\x00]+\.txt$`, nullData ? 0 : 8],
      [String.raw`[^/\x0a]+\.txt$`, 8],
      [String.raw`[\s\S]+\.txt$`, 0],
      [String.raw`.+\.txt$`, 8],
      [String.raw`(?s).+\.txt$`, 0],
    ] as const) {
      test(`rg class record framing: ${pattern}, nullData=${nullData}, captures=${captures}`, () => {
        const prepared = prepareErgonomicRegex([pattern], {
          kind: "rg", fixed: false, caseMode: "sensitive", whole: false, word: false,
          nullData, binaryText: true, captures, forceVm: true,
        });
        if (prepared.mode !== "vm") assert.fail("expected VM matcher");
        assert.deepEqual(prepared.vm.matchBytes(Buffer.from("dir/two\nlines.txt"), true), [{ start, end: 17 }]);
        assert.deepEqual(prepared.vm.matchBytes(Buffer.from("plain.txt"), true), [{ start: 0, end: 9 }]);
      });
    }
  }
}

for (const pattern of [String.raw`([^/]+)\.txt$`, String.raw`(?P<base>[^/]+)\.txt$`]) {
  test(`rg NUL record capture ranges: ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern], {
      kind: "rg", fixed: false, caseMode: "sensitive", whole: false, word: false,
      nullData: true, binaryText: true, captures: true, forceVm: true,
    });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    const captures = new Map<string | number, { start: number; end: number }>([[1, { start: 4, end: 13 }]]);
    if (pattern.includes("base")) captures.set("base", { start: 4, end: 13 });
    assert.deepEqual(prepared.vm.matchBytes(Buffer.from("dir/two\nlines.txt"), true), [{ start: 4, end: 17, captures }]);
  });
}

