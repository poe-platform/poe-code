import assert from "node:assert/strict";
import test from "node:test";
import { decodeBytes, encodeBytes, writeEncodedBytes } from "./byte-encoding.js";

test("Base64 input matches Node's permissive raw-byte decoding", () => {
  const inputs = ["", "A", "AA", "AAA", "AAAA", "Zg==ignored", "=Zg", "Z=g", " Z!m\n9\tv? ", "-_8=", "\u015a\u0167", "\u013dZg", "\ud85a\udc67", "\xffZg\0"];
  for (const length of [49151, 49152, 49153, 65537, 131073]) {
    const bytes = Buffer.from(Uint8Array.from({ length }, (_, index) => index * 197 + 11));
    inputs.push(bytes.toString("base64"), bytes.toString("base64url"));
  }
  for (const input of inputs) for (const encoding of ["base64", "base64url"] as const) {
    const expected = Buffer.from(input, encoding);
    assert.deepEqual(encodeBytes(input, encoding), new Uint8Array(expected), `${encoding}: ${input.slice(0, 32)}`);
    const target = new Uint8Array(7).fill(99);
    const written = writeEncodedBytes(target, input, 1, 3, encoding);
    assert.equal(written, Math.min(3, expected.length));
    assert.deepEqual(target, Uint8Array.of(99, ...expected.subarray(0, 3), ...new Uint8Array(6 - written).fill(99)));
  }
});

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
