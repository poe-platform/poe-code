import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FILE5_45 magic/Magdir/images: version and unsigned little-endian screen dimensions.
for (const version of ["87a", "89a"]) {
  for (const [width, height] of [[1, 1], [16, 12], [256, 3], [2, 257], [32768, 65535]] as const) {
    test(`GIF${version} describes ${width} x ${height} from its header`, () => {
      const bytes = Buffer.from("474946383761010001008000004c6971ff00002c00000000010001000002024c01003b", "hex");
      bytes.write(version, 3, "ascii");
      bytes.writeUInt16LE(width, 6);
      bytes.writeUInt16LE(height, 8);
      const padded = Buffer.concat([Buffer.of(255), bytes]);
      for (const sample of [bytes, bytes.subarray(0, 13), padded.subarray(1)]) {
        assert.deepEqual(classify(sample, false), {
          description: `GIF image data, version ${version}, ${width} x ${height}`,
          mime: "image/gif", encoding: "binary",
        });
      }
    });
  }
}

test("GIF descriptions preserve the existing header admission and sniff cap", () => {
  const bytes = Buffer.from("47494638396100010300800000", "hex");
  for (let length = 0; length < 13; length++) {
    assert.notEqual(classify(bytes.subarray(0, length), false).mime, "image/gif");
    assert.notEqual(classify(bytes, false, { parameters: { bytes: length } }).mime, "image/gif");
  }
  assert.notEqual(classify(bytes, false, { exclude: new Set(["soft"]) }).mime, "image/gif");
  for (const offset of [6, 8]) {
    const invalid = Buffer.from(bytes);
    invalid.writeUInt16LE(0, offset);
    assert.notEqual(classify(invalid, true).mime, "image/gif");
  }
});
