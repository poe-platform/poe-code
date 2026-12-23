import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FFmpeg 7.0.2 Windows BMP header; description recorded with file/libmagic 5.45.
const header = Buffer.from("424db6010000000000003600000028000000100000000800000001001800000000008001000000000000000000000000000000000000", "hex");
const description = "PC bitmap, Windows 3.x format, 16 x 8 x 24, image size 384, cbSize 438, bits offset 54";

test("Windows BMP metadata uses only the bounded header, including offset views", () => {
  const padded = Buffer.concat([Buffer.from([255]), header]);
  for (const bytes of [header, header.subarray(0, 38), padded.subarray(1)]) {
    for (const complete of [false, true]) {
      assert.deepEqual(classify(bytes, complete), { description, mime: "image/bmp", encoding: "binary" });
    }
  }
});

test("BMP retains classification when optional fields are absent or the variant differs", () => {
  for (let length = 18; length < 38; length++) {
    const expected = { description: "PC bitmap image data", mime: "image/bmp", encoding: "binary" };
    assert.deepEqual(classify(header.subarray(0, length), false), expected);
    assert.deepEqual(classify(header, true, { parameters: { bytes: length } }), expected);
  }
  for (const size of [12, 52, 56, 108, 124]) {
    const variant = Buffer.from(header);
    variant.writeUInt32LE(size, 14);
    assert.equal(classify(variant, true).description, "PC bitmap image data");
  }
  assert.notEqual(classify(header.subarray(0, 17), false).mime, "image/bmp");
  assert.notEqual(classify(header, true, { exclude: new Set(["soft"]) }).mime, "image/bmp");
});
