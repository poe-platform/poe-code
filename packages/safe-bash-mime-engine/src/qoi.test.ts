import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// Recorded file 5.45 output for a 16 x 12 RGB QOI image.
const bytes = Buffer.from("716f6966000000100000000c0300fed71e19c6fe06dc2dc63fc60ec63fc60ec63fc60ec63fc60ec63fc60ec6fe1e32bec6fef7dc19c63bc615c63bc615c63bc615c63bc615c63bc615c60000000000000001", "hex");

test("QOI classification requires only the complete four-byte magic", () => {
  for (const length of [4, 14, bytes.length]) {
    assert.deepEqual(classify(bytes.subarray(0, length), length === bytes.length), {
      description: "qoif", mime: "image/x-qoi", encoding: "binary",
    });
  }
  for (const length of [0, 1, 2, 3]) {
    assert.notEqual(classify(bytes.subarray(0, length), true).mime, "image/x-qoi");
  }
  assert.equal(classify(Buffer.from("ordinary text\n"), true).mime, "text/plain");
  assert.notEqual(classify(Buffer.from("xqoif"), true).mime, "image/x-qoi");
  assert.notEqual(classify(bytes, true, { parameters: { bytes: 3 } }).mime, "image/x-qoi");
  assert.notEqual(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "image/x-qoi");
});
