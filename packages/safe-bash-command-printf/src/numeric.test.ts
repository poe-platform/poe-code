import assert from "node:assert/strict";
import test from "node:test";
import { formatFloat, formatInteger } from "./numeric.js";

test("Wasm integer formatting preserves all bits and applies prefixes before padding", () => {
  for (const [value, conversion, precision, flags, width, expected] of [
    [-9223372036854775808n, "d", undefined, "0", 22, "-009223372036854775808"],
    [18446744073709551615n, "u", undefined, "", 0, "18446744073709551615"],
    [18446744073709551615n, "X", undefined, "#", 0, "0XFFFFFFFFFFFFFFFF"],
    [42n, "x", undefined, "#0", 8, "0x00002a"],
    [42n, "X", 4, "#0", 8, "  0X002A"],
    [42n, "d", 4, "-0", 8, "0042    "],
    [0n, "o", 0, "#", 0, "0"],
    [0n, "d", 0, "+", 4, "   +"],
  ] as const) assert.equal(formatInteger(value, conversion, precision, flags, width), expected);
});

test("Wasm integer fields are rejected before wrapping through i32", () => {
  for (const [precision, width] of [[1001, 0], [0, 1000001], [2 ** 32, 0], [0, 2 ** 32], [0, -1]] as const) {
    assert.throws(() => formatInteger(1n, "d", precision, "", width), /format width or precision is too large/);
  }
  assert.equal(formatInteger(1n, "d", 0, "", 0), "1");
});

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

test("operand transfer preserves numeric prefixes and range diagnostics", () => {
  assert.deepEqual(formatFloat("1" + "é".repeat(3000), "g", undefined, "", 0), {text: "1", error: "invalid number"});
  assert.deepEqual(formatFloat("1".repeat(4097), "g", undefined, "", 0), {text: "1.11111e+4096"});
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

test("streamed operands preserve exponent, locale, special values, and rounding", () => {
  for (const [operand, expected, error] of [
    ["1".repeat(20000), "inf", "Numerical result out of range"],
    ["1e-" + "9".repeat(20000), "0", "Numerical result out of range"],
    ["-0." + "0".repeat(20000), "-0", undefined],
    ["0x" + "0".repeat(20000) + "1p0", "1", undefined],
    ["0." + "0".repeat(20000) + "1e20001", "1", undefined],
    ["1e+" + "0".repeat(20000), "1", undefined],
    ["nan(" + "a".repeat(20000) + ")", "nan", undefined],
    ["1" + "é".repeat(20000), "1", "invalid number"],
    ["0".repeat(20000) + "1e+", "1", "invalid number"],
  ] as const) {
    assert.deepEqual(formatFloat(operand, "g", undefined, "", 0), {text: expected, ...(error ? {error} : {})});
  }
  const midpoint = "1.0000000000000000000542101086242752217003726400434970855712890625" + "0".repeat(20000);
  assert.deepEqual(formatFloat(midpoint, "a", undefined, "", 0), {text: "0x8p-3"});
  assert.deepEqual(formatFloat(midpoint + "1", "a", undefined, "", 0), {text: "0x8.000000000000001p-3"});
  assert.deepEqual(formatFloat("0".repeat(12299) + "1,5", "f", 1, "+", 0,
    {decimal: ",", thousands: ".", groups: [3, 3]}), {text: "+1,5"});
});
