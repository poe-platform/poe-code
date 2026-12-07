import assert from "node:assert/strict";
import test from "node:test";
import { decodeBytes } from "./byte-encoding.js";

test("Base64 output matches Node across padding and codec transfer boundaries", () => {
  for (const length of [0, 1, 2, 3, 255, 49151, 49152, 49153, 65537, 131073]) {
    const bytes = Uint8Array.from({ length }, (_, index) => index * 197 + 11);
    for (const encoding of ["base64", "base64url"] as const) {
      assert.equal(decodeBytes(bytes, encoding), Buffer.from(bytes).toString(encoding));
    }
  }
});

test("Base64 output respects byte views and caller ranges without mutating input", () => {
  const original = Uint8Array.of(17, 0, 1, 254, 255, 33);
  const bytes = original.subarray(1, 5);
  for (const [start, end] of [[0, 4], [1, 3], [2, 2], [3, 1], [-1, 2], [0, 99]]) {
    for (const encoding of ["base64", "base64url"] as const) {
      assert.equal(
        decodeBytes(bytes, encoding.toUpperCase(), start, end),
        Buffer.from(bytes).toString(encoding, start, end)
      );
    }
  }
  assert.deepEqual(original, Uint8Array.of(17, 0, 1, 254, 255, 33));
});
