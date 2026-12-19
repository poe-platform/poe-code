import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FILE5_45 magic/Magdir/images: four-byte CgBI chunk, then IHDR at offset 24.
const png = Buffer.from("89504e470d0a1a0a000000044367424940000002ee48c0420000000d49484452000000010000000108060000001f15c489000000074944415463f8ffffff7f00089786810000000049454e44ae426082", "hex");

test("CgBI PNG uses the shifted IHDR for dimensions, color and interlacing", () => {
  for (const [width, height, depth, color, interlace, description] of [
    [1, 1, 8, 6, 0, "1 x 1, 8-bit/color RGBA, non-interlaced"],
    [17, 64, 16, 2, 1, "17 x 64, 16-bit/color RGB, interlaced"],
    [64, 17, 4, 0, 0, "64 x 17, 4-bit grayscale, non-interlaced"],
  ] as const) {
    const storage = Buffer.concat([Buffer.of(255), png]);
    const bytes = storage.subarray(1);
    bytes.writeUInt32BE(width, 32);
    bytes.writeUInt32BE(height, 36);
    bytes.set([depth, color, 0, 0, interlace], 40);
    for (const complete of [false, true]) assert.deepEqual(classify(bytes, complete), {
      description: `PNG image data (CgBI), ${description}`, mime: "image/png", encoding: "binary",
    });
  }
});

test("CgBI PNG respects bounded prefixes and soft exclusion", () => {
  for (let length = 0; length < 49; length++) {
    assert.notEqual(classify(png.subarray(0, length), false).mime, "image/png", `prefix ${length}`);
    assert.notEqual(classify(png, true, { parameters: { bytes: length } }).mime, "image/png", `cap ${length}`);
  }
  assert.equal(classify(png.subarray(0, 49), false).mime, "image/png");
  assert.notEqual(classify(png, true, { exclude: new Set(["soft"]) }).mime, "image/png");
});

test("CgBI PNG rejects malformed chunk headers and invalid IHDR fields", () => {
  for (const [offset, value] of [
    [0, 0], [11, 3], [12, 0], [27, 12], [28, 0], [35, 0], [39, 0],
    [40, 4], [41, 5], [42, 1], [43, 1], [44, 2],
  ] as const) {
    const bytes = Buffer.from(png);
    bytes[offset] = value;
    assert.notEqual(classify(bytes, true).mime, "image/png", `offset ${offset}`);
  }
});
