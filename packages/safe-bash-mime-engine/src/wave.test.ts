import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FILE5_45 magic/Magdir/riff: fmt-first Microsoft PCM WAVE.
const sample = Buffer.from("524946463400000057415645666d74201000000001000100401f0000401f000001000800646174611000000080808080808080808080808080808080", "hex");
const label = "RIFF (little-endian) data, WAVE audio";

test("WAVE describes PCM depth, channels and sample rate from the first fmt chunk", () => {
  for (const channels of [1, 2]) for (const depth of [8, 16, 24, 32]) {
    for (const rate of [8000, 16000, 44100, 48000, 96000]) {
      const bytes = Buffer.from(sample);
      bytes.writeUInt16LE(channels, 22);
      bytes.writeUInt32LE(rate, 24);
      bytes.writeUInt16LE(depth, 34);
      const offset = Buffer.concat([Buffer.of(0), bytes]).subarray(1);
      for (const input of [bytes, bytes.subarray(0, 36), offset]) assert.deepEqual(classify(input, false), {
        description: `${label}, Microsoft PCM, ${depth} bit, ${channels === 1 ? "mono" : "stereo"} ${rate} Hz`,
        mime: "audio/x-wav", encoding: "binary",
      });
    }
  }
});

test("WAVE reads only complete fields and keeps short or unsupported headers safe", () => {
  for (let length = 0; length <= 36; length++) {
    const detected = classify(sample.subarray(0, length), false);
    assert.equal(detected.mime === "audio/x-wav", length >= 12);
    if (length < 12) continue;
    const suffix = length < 22 ? "" : ", Microsoft PCM"
      + (length >= 36 ? ", 8 bit" : "")
      + (length >= 24 ? ", mono" : "")
      + (length >= 28 ? " 8000 Hz" : "");
    assert.equal(detected.description, label + suffix, `length ${length}`);
    assert.deepEqual(classify(sample, true, { parameters: { bytes: length } }), detected);
  }
  for (const [offset, value] of [[12, 0], [16, 15], [20, 3]] as const) {
    const bytes = Buffer.from(sample);
    bytes[offset] = value;
    assert.equal(classify(bytes, true).description, label);
  }
  const bytes = Buffer.from(sample);
  bytes.writeUInt16LE(6, 22);
  bytes.writeUInt32LE(0xffffffff, 24);
  assert.equal(classify(bytes, true).description, `${label}, Microsoft PCM, 8 bit, 6 channels`);
  assert.notEqual(classify(sample, true, { exclude: new Set(["soft"]) }).mime, "audio/x-wav");
});
