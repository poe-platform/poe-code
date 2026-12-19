import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// FILE5_45 magic/Magdir/audio: MThd and big-endian format, tracks, division.
const midi = Buffer.from("4d546864000000060000000100604d54726b0000000400ff2f00", "hex");

test("MIDI reports the recorded description and MIME from an extensionless header", () => {
  for (const complete of [false, true]) {
    const padded = Buffer.concat([Buffer.of(0), midi]);
    assert.deepEqual(classify(padded.subarray(1), complete), {
      description: "Standard MIDI data (format 0) using 1 track at 1/96",
      mime: "audio/midi", encoding: "binary",
    });
  }
  assert.equal(sniffMimeType("/sample", midi), "audio/midi");
  const smpte = Buffer.from(midi);
  smpte.writeUInt16BE(1, 8);
  smpte.writeUInt16BE(2, 10);
  smpte.writeUInt16BE(0xe728, 12);
  assert.equal(classify(smpte, true).description,
    "Standard MIDI data (format 1) using 2 tracks at 1/26408 SMPTE");
});

test("MIDI reads only fields present in the bounded prefix", () => {
  for (let length = 0; length <= 14; length++) {
    for (const complete of [false, true]) {
      const result = classify(midi.subarray(0, length), complete);
      if (length < 4) assert.notEqual(result.mime, "audio/midi");
      else {
        const description = "Standard MIDI data"
          + (length >= 10 ? " (format 0)" : "")
          + (length >= 12 ? " using 1 track" : "")
          + (length >= 14 ? " at 1/96" : "");
        assert.deepEqual(result, { description, mime: "audio/midi", encoding: "binary" });
        assert.deepEqual(classify(midi, complete, { parameters: { bytes: length } }), result);
      }
    }
  }
});

test("MIDI requires its signature at offset zero and honors soft exclusion", () => {
  for (const bytes of [Buffer.concat([Buffer.of(0), midi]), Buffer.from("MThx"), Buffer.from("mthd")]) {
    assert.notEqual(classify(bytes, true).mime, "audio/midi");
  }
  assert.notEqual(classify(midi, true, { exclude: new Set(["soft"]) }).mime, "audio/midi");
  assert.equal(sniffMimeType("/sample.mid", Buffer.from("ordinary text\n")), "text/plain");
});
