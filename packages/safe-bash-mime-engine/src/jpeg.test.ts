import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FFmpeg 7.0.2 JPEG; description recorded with file/libmagic 5.45.
const sample = Buffer.from("ffd8fffe000f4c61766336312e332e31303000ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004d000101000000000000000000000000000000050101010100000000000000000000000000000506100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080008001003011200021200031200ffda000c03010002110311003f0082334238000fffd9", "hex");
const description = "JPEG image data, baseline, precision 8, 16x8, components 3";
const frame = sample.indexOf(Buffer.from([0xff, 0xc0]));
const frameEnd = frame + 2 + sample.readUInt16BE(frame + 2);

test("baseline JPEG reports recorded precision, dimensions and components", () => {
  for (const bytes of [sample, sample.subarray(0, frameEnd), Buffer.concat([Buffer.of(0), sample]).subarray(1)]) {
    assert.deepEqual(classify(bytes, false), { description, mime: "image/jpeg", encoding: "binary" });
  }
  const changed = Buffer.from(sample);
  changed.writeUInt16BE(240, frame + 5);
  changed.writeUInt16BE(320, frame + 7);
  assert.equal(classify(changed, true).description, "JPEG image data, baseline, precision 8, 320x240, components 3");
});

test("JPEG keeps classification when optional frame details are missing or malformed", () => {
  for (let length = 4; length < frameEnd; length++) {
    assert.deepEqual(classify(sample.subarray(0, length), false), {
      description: "JPEG image data", mime: "image/jpeg", encoding: "binary",
    }, `length ${length}`);
    assert.equal(classify(sample, true, { parameters: { bytes: length } }).description, "JPEG image data");
  }
  for (const [offset, value] of [[5, 0], [5, 1], [4, 255], [frame + 1, 0xc2],
    [frame + 3, 7], [frame + 3, 255], [frame + 9, 0], [frame + 9, 4]]) {
    const bytes = Buffer.from(sample);
    bytes[offset!] = value!;
    assert.equal(classify(bytes, true).description, "JPEG image data");
  }
  for (const marker of [0xda, 0xd9]) {
    const bytes = Buffer.concat([sample.subarray(0, 2), Buffer.from([0xff, marker]), sample.subarray(2)]);
    assert.equal(classify(bytes, true).description, "JPEG image data");
  }
  assert.notEqual(classify(sample, true, { exclude: new Set(["soft"]) }).mime, "image/jpeg");
});
