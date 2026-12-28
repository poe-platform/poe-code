import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { acceptsMimeType, sniffMimeType } from "./index.js";

// Complete 3x2 greyscale BigTIFF images, independently decoded with libtiff 4.5.1.
// Both contain the pixels [0, 64, 128, 192, 224, 255] and use 20-byte IFD entries.
const fixtures = [
  ["little", "49492b00080000001000000000000000090000000000000000010300010000000000000003000000000000000101030001000000000000000200000000000000020103000100000000000000080000000000000003010300010000000000000001000000000000000601030001000000000000000100000000000000110110000100000000000000d4000000000000001501030001000000000000000100000000000000160104000100000000000000020000000000000017011000010000000000000006000000000000000000000000000000004080c0e0ff"],
  ["big", "4d4d002b00080000000000000000001000000000000000090100000300000000000000010003000000000000010100030000000000000001000200000000000001020003000000000000000100080000000000000103000300000000000000010001000000000000010600030000000000000001000100000000000001110010000000000000000100000000000000d40115000300000000000000010001000000000000011600040000000000000001000000020000000001170010000000000000000100000000000000060000000000000000004080c0e0ff"],
] as const;

for (const [endian, hex] of fixtures) {
  const fixture = Buffer.from(hex, "hex");
  const expected = {
    description: `Big TIFF image data, ${endian}-endian`, mime: "image/tiff", encoding: "binary",
  };

  test(`BigTIFF ${endian}-endian complete images and prefixes use the image MIME type`, () => {
    for (const length of [16, fixture.length]) {
      const bytes = new Uint8Array(fixture.subarray(0, length));
      const padded = new Uint8Array(length + 9);
      padded.set(bytes, 7);
      for (const sample of [bytes, padded.subarray(7, 7 + length)]) {
        for (const complete of [false, true]) {
          assert.deepEqual(classify(sample, complete), expected);
          assert.equal(acceptsMimeType(["image/tiff"], classify(sample, complete).mime), true);
        }
        for (const path of ["upload", "wrong.txt", "image.tif"]) {
          const mime = sniffMimeType(path, sample);
          assert.equal(mime, "image/tiff");
          assert.equal(acceptsMimeType(["image/tiff"], mime), true);
        }
      }
    }
  });

  test(`BigTIFF ${endian}-endian signature checks stay within the supplied prefix`, () => {
    for (let length = 0; length < 4; length++) {
      assert.notEqual(classify(fixture.subarray(0, length), false).mime, "image/tiff");
      assert.notEqual(sniffMimeType("upload", fixture.subarray(0, length)), "image/tiff");
      assert.notEqual(classify(fixture, true, { parameters: { bytes: length } }).mime, "image/tiff");
    }
    for (const length of [4, 8, 16]) {
      assert.deepEqual(classify(fixture, true, { parameters: { bytes: length } }), expected);
      assert.equal(sniffMimeType("upload", fixture.subarray(0, length)), "image/tiff");
    }
    assert.notEqual(classify(fixture, true, { exclude: new Set(["soft"]) }).mime, "image/tiff");
    assert.notEqual(classify(Buffer.concat([Buffer.of(0), fixture]), true).mime, "image/tiff");
    assert.notEqual(sniffMimeType("upload", Buffer.concat([Buffer.of(0), fixture])), "image/tiff");
  });

  test(`classic TIFF ${endian}-endian signatures retain their existing classification`, () => {
    const header = Buffer.from(endian === "little" ? "49492a0000000000" : "4d4d002a00000000", "hex");
    assert.deepEqual(classify(header, false), {
      description: `TIFF image data, ${endian}-endian`, mime: "image/tiff", encoding: "binary",
    });
    assert.equal(sniffMimeType("wrong.txt", header), "image/tiff");
  });
}
