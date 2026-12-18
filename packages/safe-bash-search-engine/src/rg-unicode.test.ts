import assert from "node:assert/strict";
import test from "node:test";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "rg", fixed: false, caseMode: "sensitive", whole: false, word: false, nullData: false, forceVm: true } as const;

// Recorded Rust-profile contract; offsets are UTF-8 bytes.
for (const [pattern, text, expected] of [
  [String.raw`\d+`, "١2", [{ start: 0, end: 3 }]],
  [String.raw`\s+`, "\u00a0 ", [{ start: 0, end: 3 }]],
  [String.raw`\p{greek}+`, "αβa", [{ start: 0, end: 4 }]],
  [String.raw`\p{Greek}+`, "αβa", [{ start: 0, end: 4 }]],
  [String.raw`\P{greek}+`, "αβa", [{ start: 4, end: 5 }]],
  [String.raw`[\p{greek}]+`, "αβa", [{ start: 0, end: 4 }]],
] as const) {
  test(`rg Unicode class ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern], config);
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode(text), true), expected);
  });
}

for (const pattern of ["É", "[É]", String.raw`\x{C9}`, "é", "E"]) {
  test(`rg Unicode smart case ${pattern}`, () => {
    const prepared = prepareErgonomicRegex([pattern], { ...config, caseMode: "smart" });
    if (prepared.mode !== "vm") assert.fail("expected VM matcher");
    assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("éÉeE"), true),
      pattern === "é" ? [{ start: 0, end: 2 }, { start: 2, end: 4 }] :
        pattern === "E" ? [{ start: 5, end: 6 }] : [{ start: 2, end: 4 }]);
  });
}

test("rg fixed Unicode smart case", () => {
  const prepared = prepareErgonomicRegex(["É"], { ...config, fixed: true, caseMode: "smart" });
  if (prepared.mode !== "vm") assert.fail("expected VM matcher");
  assert.deepEqual(prepared.vm.matchBytes(new TextEncoder().encode("éÉ"), true), [{ start: 2, end: 4 }]);
});
