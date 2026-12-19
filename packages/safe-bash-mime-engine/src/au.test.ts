import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FILE5_45 magic/Magdir/audio: 24-byte AU header, eight silent 16-bit samples.
const sample = Buffer.from("2e736e6400000018000000100000000300001f400000000100000000000000000000000000000000", "hex");

test("AU recognizes big-endian encoding, channels and sample rate in bounded prefixes", () => {
  for (const bytes of [sample, sample.subarray(0, 24), Buffer.concat([Buffer.of(0), sample]).subarray(1)]) {
    for (const complete of [false, true]) assert.deepEqual(classify(bytes, complete), {
      description: "Sun/NeXT audio data: 16-bit linear PCM, mono, 8000 Hz", mime: "audio/basic", encoding: "binary",
    });
  }
  for (const [encoding, description] of [
    [1, "8-bit ISDN mu-law"], [2, "8-bit linear PCM [REF-PCM]"], [3, "16-bit linear PCM"],
    [4, "24-bit linear PCM"], [5, "32-bit linear PCM"], [6, "32-bit IEEE floating point"],
    [7, "64-bit IEEE floating point"],
  ] as const) {
    const bytes = Buffer.from(sample);
    bytes.writeUInt32BE(encoding, 12);
    assert.deepEqual(classify(bytes.subarray(0, 16), false), {
      description: `Sun/NeXT audio data: ${description},`, mime: "audio/basic", encoding: "binary",
    });
  }
});

test("AU safely handles every short header and rejects nonmatching magic and little-endian encoding", () => {
  for (let length = 0; length < 24; length++) {
    const detected = classify(sample.subarray(0, length), false);
    assert.equal(detected.mime === "audio/basic", length >= 16, `length ${length}`);
    if (length >= 4) assert.ok(detected.description.startsWith("Sun/NeXT audio data:"));
  }
  for (let offset = 0; offset < 4; offset++) {
    const bytes = Buffer.from(sample);
    bytes[offset] = bytes[offset]! ^ 1;
    assert.notEqual(classify(bytes, true).mime, "audio/basic");
  }
  const littleEndian = Buffer.from(sample);
  littleEndian.writeUInt32LE(3, 12);
  assert.notEqual(classify(littleEndian, true).mime, "audio/basic");
  assert.notEqual(classify(sample, true, { exclude: new Set(["soft"]) }).mime, "audio/basic");
  assert.notEqual(classify(sample, true, { parameters: { bytes: 15 } }).mime, "audio/basic");
  assert.equal(classify(Buffer.from("524946460400000057415645", "hex"), true).mime, "audio/x-wav");
  assert.equal(classify(Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex"), true).mime, "video/mp4");
});
