import assert from "node:assert/strict";
import test from "node:test";
import { parseSize } from "./numeric.js";

test("Wasm size parsing keeps signed 64-bit values across input growth", () => {
  const encoder = new TextEncoder();
  const minimum = parseSize(encoder.encode("-9223372036854775808"), "absolute");
  const maximum = parseSize(encoder.encode("9223372036854775807"), "absolute");
  assert.deepEqual(parseSize(encoder.encode("0".repeat(131077) + "2KiB"), "relative"),
    { value: 2048n, mode: "relative", error: 0, start: 0 });
  assert.deepEqual(minimum, { value: -(1n << 63n), mode: "relative", error: 0, start: 0 });
  assert.deepEqual(maximum, { value: (1n << 63n) - 1n, mode: "absolute", error: 0, start: 0 });
  assert.equal(parseSize(encoder.encode("9223372036854775808"), "absolute").error, 2);
  assert.equal(parseSize(encoder.encode("+1"), "relative").error, 3);
  assert.equal(parseSize(encoder.encode("0"), "down").error, 4);
  const invalid = parseSize(Uint8Array.of(32, 60, 32, 255), "absolute");
  assert.equal(invalid.error, 1);
  assert.equal(invalid.start, 3);
});
