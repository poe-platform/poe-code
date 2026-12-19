import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// Header from the 16 x 12 Radiance fixture; expected output from file 5.45.
const header = Buffer.from("#?RADIANCE\nGAMMA=1\nFORMAT=32-bit_rle_rgbe\n\n-Y 12 +X 16\n");

test("Radiance identifies only its fixed header, including nonzero byte offsets", () => {
  const padded = Buffer.concat([Buffer.alloc(7), header]);
  for (const bytes of [header, header.subarray(0, 11), padded.subarray(7)]) {
    assert.deepEqual(classify(bytes, false), {
      description: "Radiance HDR image data",
      mime: "image/vnd.radiance",
      encoding: "binary",
    });
    assert.equal(sniffMimeType("/sample", bytes), "image/vnd.radiance");
  }
});

test("Radiance requires the complete signature at offset zero and honors classification limits", () => {
  for (let length = 0; length < 11; length++) {
    assert.notEqual(classify(header.subarray(0, length), false).mime, "image/vnd.radiance");
  }
  for (const text of ["#?RADIANCEx\n", "#?RADIANCE\r\n", "x#?RADIANCE\n", "ordinary text\n"]) {
    assert.equal(sniffMimeType("/sample.hdr", Buffer.from(text)), "text/plain");
  }
  assert.equal(classify(header, false, { parameters: { bytes: 10 } }).mime, "text/plain");
  assert.equal(classify(header, false, { parameters: { bytes: 11 } }).mime, "image/vnd.radiance");
  assert.equal(classify(header, false, { exclude: new Set(["soft"]) }).mime, "text/plain");
});
