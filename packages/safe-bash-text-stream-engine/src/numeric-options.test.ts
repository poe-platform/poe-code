import assert from "node:assert/strict";
import test from "node:test";
import { numericOptions } from "./stream-inspection/numeric-options.js";

// Recorded with GNU strings (binutils 2.42), LC_ALL=C and POSIXLY_CORRECT unset:
// strings input -4 exits 1 with "invalid integer argument nput";
// strings -4 input and strings input -n 4 both succeed.
// Legacy selection deliberately preserves GNU's argv-permutation quirk.
test("legacy numeric selection preserves GNU strings operand-order behavior", () => {
  for (const [args, legacyValue] of [
    [["input", "-4"], "nput"],
    [["-4", "input"], "4"],
    [["input", "-4", "-a"], "a"],
  ] as const) {
    const parsed = numericOptions(args, "an:", { all: "a", bytes: "n" });
    assert.equal(parsed.legacyValue, legacyValue);
    assert.deepEqual(parsed.operands, ["input"]);
  }
});

test("explicit numeric options after operands retain their value", () => {
  const parsed = numericOptions(["input", "-n", "4"], "an:", { all: "a", bytes: "n" });
  assert.equal(parsed.legacyValue, undefined);
  assert.deepEqual(parsed.values.get("n"), ["4"]);
  assert.deepEqual(parsed.operands, ["input"]);
});
