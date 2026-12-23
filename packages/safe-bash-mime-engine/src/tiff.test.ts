import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

test("ordinary TIFF directories describe endian-aware fields without following raster offsets", () => {
  for (const little of [true, false]) {
    const bytes = new Uint8Array(8 + 2 + 5 * 12 + 4);
    const view = new DataView(bytes.buffer);
    bytes.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
    view.setUint32(4, 8, little);
    view.setUint16(8, 5, little);
    for (const [i, [tag, value]] of [[256, 16], [257, 8], [258, 400], [259, 32773], [262, 2]].entries()) {
      const offset = 10 + 12 * i;
      view.setUint16(offset, tag!, little);
      view.setUint16(offset + 2, 3, little);
      view.setUint32(offset + 4, tag === 258 ? 3 : 1, little);
      view.setUint16(offset + 8, value!, little);
    }
    // A cyclic next-directory pointer must never be followed.
    view.setUint32(bytes.length - 4, 8, little);
    const description = `TIFF image data, ${little ? "little" : "big"}-endian, direntries=5, height=8, bps=400, compression=PackBits (Macintosh RLE), PhotometricInterpretation=RGB, width=16`;
    for (const sample of [bytes, Uint8Array.from([0, ...bytes]).subarray(1)]) {
      assert.deepEqual(classify(sample, false), { description, mime: "image/tiff", encoding: "binary" });
    }
    view.setUint16(10 + 2, 4, little);
    view.setUint32(10 + 8, 123456, little);
    assert.ok(classify(bytes, true).description.endsWith(", width=123456"));
  }
});

test("TIFF optional metadata remains bounded by available bytes and preserves classification", () => {
  const bytes = Buffer.from("49492a0008000000010000010400010000001000000000000000", "hex");
  for (let length = 8; length < bytes.length; length++) {
    const result = classify(bytes.subarray(0, length), false);
    assert.equal(result.mime, "image/tiff");
    assert.equal(result.encoding, "binary");
    assert.equal(result.description, "TIFF image data, little-endian"
      + (length >= 10 ? ", direntries=1" : "") + (length >= 22 ? ", width=16" : ""));
    assert.deepEqual(classify(bytes, true, { parameters: { bytes: length } }), result);
  }
  for (const offset of [0, 7, bytes.length - 1, 0xffffffff]) {
    const bad = Buffer.from(bytes);
    bad.writeUInt32LE(offset, 4);
    assert.equal(classify(bad, true).description, "TIFF image data, little-endian");
  }
  bytes.writeUInt16LE(0xffff, 8);
  assert.equal(classify(bytes, true).description, "TIFF image data, little-endian, direntries=65535, width=16");
  bytes.writeUInt32LE(0xffffffff, 14);
  assert.equal(classify(bytes, true).description, "TIFF image data, little-endian, direntries=65535");
  assert.notEqual(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "image/tiff");
});
