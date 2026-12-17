import assert from "node:assert/strict";
import test from "node:test";
import { reverseEmacsSteps } from "./bre-engine.js";
import { exprMatchCeilings } from "./execution/protocol.js";

// GNU coreutils tac 9.4, glibc: language collation permits multibyte ranges.
for (const collate of ["en_US.UTF-8", "C.UTF-8", "C", "en_US.UTF-8"]) {
  test(`Emacs multibyte range with ${collate} collation`, () => {
    const matches = () => [...reverseEmacsSteps({
      kind: "bre-search", pattern: new TextEncoder().encode("[à-ø]"),
      profile: "utf8-scalar", collate, limits: exprMatchCeilings,
    }, new TextEncoder().encode("Xé:Z"))].filter(Boolean);
    if (collate === "en_US.UTF-8") assert.deepEqual(matches(), [{ start: 1, end: 3 }]);
    else assert.throws(matches, { category: "syntax", message: "Invalid collation character" });
  });
}

test("Emacs language collation retains matching work limits", () => {
  assert.throws(() => [...reverseEmacsSteps({
    kind: "bre-search", pattern: new TextEncoder().encode("[à-ø]"),
    profile: "utf8-scalar", collate: "en_US.UTF-8",
    limits: { ...exprMatchCeilings, maxSteps: 1 },
  }, new TextEncoder().encode("é"))], { category: "limit" });
});

// glibc regex ranges order lowercase letters before the uppercase alphabet;
// this differs from strcoll/Intl.Collator's per-letter case ordering.
for (const [pattern, subject, matched] of [
  ["[a-z]", "X", false], ["[a-z]", "é", true], ["[a-z]", "É", false],
  ["[A-Z]", "é", false], ["[A-Z]", "É", true],
  ["[A-c]", "B", false], ["[a-C]", "z", true], ["[a-C]", "B", true],
  ["[à-ø]", "É", false], ["[[=e=]]", "É", true],
] as const) {
  test(`Emacs language range ${pattern} on ${subject}`, () => {
    const bytes = new TextEncoder().encode(subject);
    const matches = [...reverseEmacsSteps({
      kind: "bre-search", pattern: new TextEncoder().encode(pattern),
      profile: "utf8-scalar", collate: "en_US.UTF-8", limits: exprMatchCeilings,
    }, bytes)].filter(Boolean);
    assert.deepEqual(matches, matched ? [{ start: 0, end: bytes.length }] : []);
  });
}
