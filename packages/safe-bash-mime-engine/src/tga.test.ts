import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// 16 x 12, uncompressed RGB; FILE5_45 magic/Magdir/images Targa rule.
const header = Buffer.from("00000200000000000000000010000c001800", "hex");
const expected = { description: "Targa image data", mime: "image/x-tga", encoding: "binary" };

test("Targa recognition needs only the header, including a nonzero buffer offset", () => {
  const padded = Buffer.concat([Buffer.of(255), header]);
  for (const bytes of [header, padded.subarray(1)]) {
    assert.deepEqual(classify(bytes, true), expected);
    assert.deepEqual(classify(bytes, false), expected);
    assert.equal(sniffMimeType("/sample", bytes), expected.mime);
  }
});

test("Targa accepts the reference image types, depths, and descriptor flags", () => {
  for (const type of [1, 2, 3, 9, 10, 11, 16, 17, 18, 19, 24, 25, 26, 27, 32, 33]) {
    const bytes = Buffer.from(header);
    bytes[2] = type;
    assert.deepEqual(classify(bytes, false), expected);
  }
  for (const depth of [1, 8, 15, 16, 24, 32]) {
    const bytes = Buffer.from(header);
    bytes[16] = depth;
    assert.deepEqual(classify(bytes, false), expected);
  }
  for (const descriptor of [0, 1, 8, 10, 12, 15, 0x20, 0x40, 0x80, 0xb8]) {
    const bytes = Buffer.from(header);
    bytes[17] = descriptor;
    assert.deepEqual(classify(bytes, false), expected);
  }
  const colorMap = Buffer.from(header);
  colorMap.set([1, 1, 1, 0, 2, 0, 24], 1);
  assert.deepEqual(classify(colorMap, false), expected);
});

test("Targa rejects neighboring headers outside the reference decision tree", () => {
  for (const [offset, value] of [
    [1, 2], [1, 128], [2, 0], [2, 4], [2, 34], [2, 64], [2, 128],
    [7, 64], [7, 128], [16, 0], [16, 7], [16, 14], [16, 17], [16, 25], [16, 33],
    [17, 11], [17, 0x2b], [17, 0xc0], [17, 0xff],
  ] as const) {
    const bytes = Buffer.from(header);
    bytes[offset] = value;
    assert.notEqual(classify(bytes, false).mime, expected.mime, `byte ${offset} = ${value}`);
  }
});

test("Targa respects truncation, sniff limits, exclusions, and content over filenames", () => {
  for (let length = 0; length < header.length; length++) {
    assert.notEqual(classify(header.subarray(0, length), false).mime, expected.mime);
    assert.notEqual(classify(header, true, { parameters: { bytes: length } }).mime, expected.mime);
  }
  assert.deepEqual(classify(header, true, { parameters: { bytes: 18 } }), expected);
  assert.notEqual(classify(header, true, { exclude: new Set(["soft"]) }).mime, expected.mime);
  assert.equal(sniffMimeType("/sample.tga", Buffer.from("ordinary text\n")), "text/plain");
});
