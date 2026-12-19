import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";

function opus(channels = 1, rate = 8000, version = 1, mapping = 0): Buffer {
  const bytes = Buffer.alloc(47);
  bytes.write("OggS");
  bytes[5] = 2;
  bytes[26] = 1;
  bytes[27] = 19;
  bytes.write("OpusHead", 28);
  bytes[36] = version;
  bytes[37] = channels;
  bytes.writeUInt32LE(rate, 40);
  bytes[46] = mapping;
  return bytes;
}

// Descriptions follow FILE5_45 magic/Magdir/vorbis; no codec or host file command is needed.
test("Opus reports the identification packet's version, layout and original input rate", () => {
  for (const channels of [1, 2]) {
    for (const rate of [8000, 16000, 24000, 48000]) {
      const bytes = opus(channels, rate);
      const original = Buffer.from(bytes);
      for (const complete of [false, true]) {
        assert.deepEqual(classify(bytes, complete), {
          description: `Ogg data, Opus audio, version 0.1, ${channels === 1 ? "mono" : "stereo"}, ${rate} Hz (Input Sample Rate)`,
          mime: "audio/ogg", encoding: "binary",
        });
      }
      assert.deepEqual(bytes, original);
    }
  }
});

test("Opus describes channel mapping families and unsigned versions and input rates", () => {
  for (const [channels, mapping, layout] of [
    [1, 1, "mono"], [2, 1, "stereo"], [3, 1, "linear surround"], [4, 1, "quadraphonic"],
    [5, 1, "5.0 surround"], [6, 1, "5.1 surround"], [7, 1, "6.1 surround"], [8, 1, "7.1 surround"],
    [6, 255, "6 channels"], [3, 2, "unknown channel mapping family 2, 3 channels"],
  ] as const) {
    assert.equal(classify(opus(channels, 0, 1, mapping), true).description, `Ogg data, Opus audio, version 0.1, ${layout}`);
  }
  assert.equal(classify(opus(1, 0, 15), true).description, "Ogg data, Opus audio, version 0.15, mono");
  assert.equal(classify(opus(1, 0, 16), true).description, "Ogg data, Opus audio, UNKNOWN VERSION 16");
  assert.equal(classify(opus(1, 0, 17), true).description, "Ogg data, Opus audio, UNKNOWN VERSION 17, version 0.1, mono");
  assert.equal(classify(opus(1, 0, 0), true).description, "Ogg data, Opus audio");
  assert.equal(classify(opus(1, 0xffffffff), true).description, "Ogg data, Opus audio, version 0.1, mono, 4294967295 Hz (Input Sample Rate)");
});

test("Opus only describes complete fields in the available prefix", () => {
  const bytes = opus();
  for (const [length, suffix] of [
    [36, ""], [37, ", version 0.1"], [38, ", version 0.1"],
    [43, ", version 0.1"], [44, ", version 0.1, 8000 Hz (Input Sample Rate)"],
    [46, ", version 0.1, 8000 Hz (Input Sample Rate)"],
    [47, ", version 0.1, mono, 8000 Hz (Input Sample Rate)"],
  ] as const) {
    assert.deepEqual(classify(bytes.subarray(0, length), false), {
      description: `Ogg data, Opus audio${suffix}`, mime: "audio/ogg", encoding: "binary",
    });
  }
  assert.equal(classify(bytes.subarray(0, 35), false).mime, "application/octet-stream");
});

test("Opus metadata stays inside the first packet and follows the segment table", () => {
  const bytes = opus();
  bytes[27] = 8;
  assert.equal(classify(bytes, true).description, "Ogg data, Opus audio");
  bytes[27] = 19;
  const twoPackets = Buffer.concat([bytes.subarray(0, 28), Buffer.from([1]), bytes.subarray(28), Buffer.from([0])]);
  twoPackets[26] = 2;
  assert.equal(classify(twoPackets, true).description, "Ogg data, Opus audio, version 0.1, mono, 8000 Hz (Input Sample Rate)");
  const flac = Buffer.from(bytes);
  flac.write("\x7fFLAC", 28, "latin1");
  assert.deepEqual(classify(flac, true), { description: "Ogg data, FLAC audio", mime: "audio/ogg", encoding: "binary" });
});
