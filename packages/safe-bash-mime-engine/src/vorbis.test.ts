import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";

function vorbis(channels = 1, rate = 8000, bitrate = 22400): Buffer {
  const bytes = Buffer.alloc(58);
  bytes.write("OggS");
  bytes[5] = 2;
  bytes[26] = 1;
  bytes[27] = 30;
  bytes.write("\x01vorbis", 28);
  bytes[39] = channels;
  bytes.writeUInt32LE(rate, 40);
  bytes.writeUInt32LE(bitrate, 48);
  return bytes;
}

// Recorded description format: FILE5_45 magic/Magdir/vorbis.
test("Vorbis describes mono and stereo identification packets at each sample rate", () => {
  for (const channels of [1, 2]) {
    for (const rate of [8000, 16000, 24000, 48000]) {
      const bytes = vorbis(channels, rate);
      const original = Buffer.from(bytes);
      for (const complete of [false, true]) {
        assert.deepEqual(classify(bytes, complete), {
          description: `Ogg data, Vorbis audio, ${channels === 1 ? "mono" : "stereo"}, ${rate} Hz, ~22400 bps`,
          mime: "audio/ogg", encoding: "binary",
        });
      }
      assert.deepEqual(bytes, original);
    }
  }
});

test("Vorbis respects unknown versions, multichannel layouts and unspecified bitrates", () => {
  assert.equal(classify(vorbis(6, 48000, 192000), true).description,
    "Ogg data, Vorbis audio, 6 channels, 48000 Hz, ~192000 bps");
  assert.equal(classify(vorbis(0, 0, 0), true).description, "Ogg data, Vorbis audio, 0 Hz, ~0 bps");
  assert.equal(classify(vorbis(1, 8000, 0xffffffff), true).description, "Ogg data, Vorbis audio, mono, 8000 Hz");
  const bytes = vorbis();
  bytes.writeUInt32LE(0xffffffff, 35);
  assert.equal(classify(bytes, true).description, "Ogg data, Vorbis audio, UNKNOWN VERSION 4294967295");
});

test("Vorbis describes only complete fields inside the supplied prefix", () => {
  const bytes = vorbis();
  for (const [length, suffix] of [
    [35, ""], [38, ""], [39, ""], [40, ", mono"], [43, ", mono"],
    [44, ", mono, 8000 Hz"], [47, ", mono, 8000 Hz"], [51, ", mono, 8000 Hz"],
    [52, ", mono, 8000 Hz, ~22400 bps"],
  ] as const) {
    assert.deepEqual(classify(bytes.subarray(0, length), false), {
      description: `Ogg data, Vorbis audio${suffix}`, mime: "audio/ogg", encoding: "binary",
    });
  }
  assert.equal(classify(bytes.subarray(0, 34), false).mime, "application/octet-stream");
});

test("Vorbis metadata follows the segment table and never reads the next packet", () => {
  const bytes = vorbis();
  bytes[27] = 7;
  assert.equal(classify(bytes, true).description, "Ogg data, Vorbis audio");
  bytes[27] = 30;
  const twoPackets = Buffer.concat([bytes.subarray(0, 28), Buffer.from([1]), bytes.subarray(28), Buffer.from([0])]);
  twoPackets[26] = 2;
  assert.equal(classify(twoPackets, true).description, "Ogg data, Vorbis audio, mono, 8000 Hz, ~22400 bps");
  bytes.write("\x7fFLAC", 28, "latin1");
  assert.deepEqual(classify(bytes, true), { description: "Ogg data, FLAC audio", mime: "audio/ogg", encoding: "binary" });
});
