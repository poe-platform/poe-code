import assert from "node:assert/strict";
import test from "node:test";
import { formatFloat } from "./numeric.js";

test("Wasm retains extended precision, hexadecimal values, and formatting flags", () => {
  for (const [input, conversion, precision, flags, width, expected] of [
    ["9007199254740993", "f", 0, "", 0, "9007199254740993"],
    ["1.5", "a", undefined, "", 0, "0xcp-3"],
    ["0x1.ffffffffffffffffp-16383", "a", undefined, "", 0, "0x8p-16385"],
    ["2", "e", 1, "+", 0, "+2.0e+00"],
    ["2", "f", 0, "#", 0, "2."],
    ["-1e-400", "g", undefined, "0", 12, "-000001e-400"],
  ] as const) {
    assert.deepEqual(formatFloat(input, conversion, precision, flags, width), {text: expected});
  }
});

test("operand transfer preserves numeric prefixes and diagnoses oversized input", () => {
  assert.deepEqual(formatFloat("1" + "é".repeat(3000), "g", undefined, "", 0), {text: "1", error: "invalid number"});
  assert.deepEqual(formatFloat("1".repeat(4097), "g", undefined, "", 0), {text: "0", error: "invalid number"});
  assert.deepEqual(formatFloat(" ".repeat(10000) + "1.5 ", "g", undefined, "", 0), {text: "1.5", error: "invalid number"});
  assert.deepEqual(formatFloat("-1e-5000", "g", undefined, "", 0), {text: "-0", error: "Numerical result out of range"});
});

test("formatting failure releases the request and permits the next conversion", () => {
  assert.throws(() => formatFloat("1", "f", 101, "", 0), /floating-point precision is too large/);
  assert.throws(() => formatFloat("1", "f", 0, "", 1000001), /format width or precision is too large/);
  assert.throws(() => formatFloat("1", "f", 2 ** 32, "", 0), /floating-point precision is too large/);
  assert.throws(() => formatFloat("1", "f", 0, "", 2 ** 32), /format width or precision is too large/);
  assert.deepEqual(formatFloat("-0", "f", 2, "+", 0), {text: "-0.00"});
});
