import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// file 5.45's fixed FITS signature: SIMPLE followed by two spaces and '='.
const header = Buffer.from("SIMPLE  =                    T");

test("FITS classification needs only the complete nine-byte prefix", () => {
  const padded = Buffer.concat([Buffer.alloc(7), header]);
  for (const bytes of [header, header.subarray(0, 9), padded.subarray(7)]) {
    assert.deepEqual(classify(bytes, false), {
      description: "FITS image data", mime: "image/fits", encoding: "binary",
    });
    assert.equal(sniffMimeType("/sample", bytes), "image/fits");
  }
});

test("FITS requires the exact prefix at offset zero and honors limits and exclusions", () => {
  for (let length = 0; length < 9; length++) {
    assert.notEqual(classify(header.subarray(0, length), false).mime, "image/fits");
  }
  for (const text of ["SIMPLE =", "SIMPLE   =", "SIMPLE  x", "simple  =", "xSIMPLE  =", "ordinary text\n"]) {
    assert.equal(sniffMimeType("/sample.fits", Buffer.from(text)), "text/plain");
  }
  assert.equal(classify(header, false, { parameters: { bytes: 8 } }).mime, "text/plain");
  assert.equal(classify(header, false, { parameters: { bytes: 9 } }).mime, "image/fits");
  assert.equal(classify(header, false, { exclude: new Set(["soft"]) }).mime, "text/plain");
});
