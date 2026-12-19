import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// FFmpeg 5.1.4 FLAC; descriptions recorded from FILE5_45 magic/Magdir/audio.
const sample = Buffer.from("664c6143000000220480048000000e00000e02b110f000000080348a9791dc41b89796ec3808b5b5262f8400002e0d0000004c61766635392e32372e3130300100000015000000656e636f6465723d4c61766635392e32372e313030fff86d08007f2b1174000000bfa7", "hex");
const label = "FLAC audio bitstream data";

test("FLAC describes STREAMINFO from a bounded prefix or a nonzero byte offset", () => {
  for (const bytes of [sample, sample.subarray(0, 42), Buffer.concat([Buffer.of(0), sample]).subarray(1)]) {
    for (const complete of [false, true]) assert.deepEqual(classify(bytes, complete), {
      description: label + ", 16 bit, mono, 11.025 kHz, 128 samples", mime: "audio/flac", encoding: "binary",
    });
  }
});

test("FLAC formats recognized depths, channels, rates and sample counts like file 5.45", () => {
  for (const depth of [4, 6, 8, 12, 16, 24, 32]) {
    for (let channels = 1; channels <= 8; channels++) {
      for (const rate of [11025, 16000, 22050, 24000, 32000, 44100, 48000, 64000, 88200, 96000, 128000, 176400, 192000, 256000, 352800, 384000, 12345]) {
        const bytes = Buffer.from(sample.subarray(0, 42));
        bytes[4] = 0x80; // STREAMINFO can also be the last metadata block.
        bytes.writeBigUInt64BE(BigInt(rate) << 44n | BigInt(channels - 1) << 41n | BigInt(depth - 1) << 36n | 128n, 18);
        const channel = channels === 1 ? "mono" : channels === 2 ? "stereo" : `${channels} channels`;
        assert.equal(classify(bytes, false).description,
          label + (depth === 32 ? "" : `, ${depth} bit`) + `, ${channel}`
          + (rate === 12345 ? "" : `, ${rate / 1000} kHz`) + ", 128 samples");
      }
    }
  }
  for (const [samples, expected] of [[0n, "length unknown"], [0xffffffffn, "4294967295 samples"], [0x100000000n, ">4G samples"], [0xfffffffffn, ">4G samples"]] as const) {
    const bytes = Buffer.from(sample);
    bytes.writeBigUInt64BE(bytes.readBigUInt64BE(18) & ~0xfffffffffn | samples, 18);
    assert.equal(classify(bytes, false).description, label + ", 16 bit, mono, 11.025 kHz, " + expected);
  }
});

test("FLAC preserves MIME detection and safely describes only available fields under byte caps", () => {
  for (let length = 0; length <= 42; length++) {
    const bytes = sample.subarray(0, length);
    const expected = length < 21 ? label : length === 21 ? label + ", mono, 11.025 kHz"
      : label + ", 16 bit, mono, 11.025 kHz" + (length >= 26 ? ", 128 samples" : "");
    for (const detected of [classify(bytes, false), classify(sample, true, { parameters: { bytes: length } })]) {
      assert.equal(detected.mime === "audio/flac", length >= 4, `length ${length}`);
      if (length >= 4) assert.equal(detected.description, expected, `length ${length}`);
    }
    if (length >= 4) assert.equal(sniffMimeType("/input", bytes), "audio/flac");
  }
  const unknown = Buffer.from(sample);
  unknown[4] = 1;
  assert.deepEqual(classify(unknown, true), { description: label + ", unknown version", mime: "audio/flac", encoding: "binary" });
  assert.notEqual(classify(sample, true, { exclude: new Set(["soft"]) }).mime, "audio/flac");
});
