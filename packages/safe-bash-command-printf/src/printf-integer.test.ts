import assert from "node:assert/strict";
import test from "node:test";
import { printfInteger } from "./printf-integer.js";

test("integer parsing preserves prefixes split across bounded Wasm transfers", () => {
  for (const spaces of [0, 12298, 12299, 12300, 65536]) {
    assert.deepEqual(printfInteger(" ".repeat(spaces) + "-0B11", false), {value: -3n});
    assert.deepEqual(printfInteger(" ".repeat(spaces) + "0x1f ", false), {value: 31n, error: "value not completely converted"});
  }
  assert.deepEqual(printfInteger("0".repeat(65536) + "7", false), {value: 7n});
  assert.deepEqual(printfInteger("0".repeat(12299) + "é", false), {value: 0n, error: "value not completely converted"});
});

test("integer transfers preserve all 64 bits, saturation and quoted operands", () => {
  for (const [token, unsigned, value, error] of [
    ["18446744073709551615", true, 18446744073709551615n, undefined],
    ["-9223372036854775808", false, -9223372036854775808n, undefined],
    ["-1", true, 18446744073709551615n, undefined],
    ["1".repeat(65536), false, 9223372036854775807n, "Numerical result out of range"],
    ["'🦊", false, 129418n, undefined],
    ["'\ud800", false, 55296n, undefined],
    ["", false, 0n, "invalid number"],
    ["0b", false, 0n, "value not completely converted"],
  ] as const) assert.deepEqual(printfInteger(token, unsigned), {value, ...(error ? {error} : {})});
});
