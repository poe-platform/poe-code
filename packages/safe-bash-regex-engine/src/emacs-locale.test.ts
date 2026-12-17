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
