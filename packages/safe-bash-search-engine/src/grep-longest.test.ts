import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

for (const [patterns, input, expected] of [
  [["a", "ab"], "ABa", ["AB", "a"]],
  [["a|ab"], "ABa", ["AB", "a"]],
  [["é", "école"], "ÉCOLE é", ["ÉCOLE", "é"]],
  [["b", "a.*b"], "ABxxB", ["ABxxB"]],
  [["ab", "b..b"], "ABxxBxxB", ["AB", "BxxB"]],
  [["", "ab"], "AB", ["AB"]],
] as const) test(`grep VM selects leftmost longest matches: ${patterns.join(", ")}`, () => {
  const prepared = prepareErgonomicRegex(patterns, {
    kind: "grep", fixed: false, extended: true, caseMode: "insensitive",
    whole: false, word: false, nullData: false, forceVm: true,
  });
  assert.equal(prepared.mode, "vm");
  if (prepared.mode !== "vm") return;
  const bytes = Buffer.from(input);
  assert.deepEqual(prepared.vm.matchBytes(bytes, true).map(match => bytes.subarray(match.start, match.end).toString()), expected);
});

for (const kind of ["grep", "rg"] as const) test(`${kind} ordered syntax retains first alternative`, () => {
  const prepared = prepareErgonomicRegex(["a|ab"], {
    kind, perl: kind === "grep", fixed: false, extended: true,
    caseMode: "insensitive", whole: false, word: false, nullData: false, forceVm: true,
  });
  assert.equal(prepared.mode, "vm");
  if (prepared.mode !== "vm") return;
  assert.deepEqual(prepared.vm.matchBytes(Buffer.from("AB"), true), [{ start: 0, end: 1 }]);
});
