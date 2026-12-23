import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseAvi, serializeAvi } from "./containers/avi.js";
import type { MediaDocument } from "./types.js";

// FFmpeg 7.0.2: two red 16x16 yuv420p frames at 4 fps. Both AVI-input and
// headerless rawvideo stream copies decode to these exact 768 plane bytes.
const frame = Buffer.concat([Buffer.alloc(256, 81), Buffer.alloc(64, 90), Buffer.alloc(64, 240)]);
const raw = Buffer.concat([frame, frame]);
const bitmap = Buffer.from("28000000100000001000000001000c00493432308001000000000000000000000000000000000000", "hex");
const doc: MediaDocument = {
  containerFormat: "rawvideo", timescale: 4, duration: 2, durationSeconds: 0.5,
  metadata: {}, byteLength: raw.length,
  tracks: [{
    id: 1, type: "video", handlerType: "vide", timescale: 4, duration: 2,
    language: "und", enabled: true, width: 16, height: 16,
    codecDescriptions: [{ formatFourCC: "raw ", codecName: "rawvideo", pixFmt: "yuv420p", width: 16, height: 16 }],
    samples: [0, 1].map(index => ({ data: raw.subarray(index * 384, (index + 1) * 384),
      dts: index, pts: index, cts: 0, duration: 1, size: 384, isKeyframe: true, sampleDescriptionIndex: 1 }))
  }]
};

for (const retained of [false, true]) {
  it(`copies both I420 packets with a ${retained ? "retained" : "constructed"} bitmap header`, () => {
    const input = retained ? parseAvi(readFileSync(new URL("./fixtures/i420.avi", import.meta.url))) : doc;
    const output = Buffer.from(serializeAvi(input));
    const strh = output.indexOf("strh") + 8;
    assert.equal(output.toString("ascii", strh + 4, strh + 8), "I420");
    assert.equal(output.readUInt32LE(strh + 20), 1);
    assert.equal(output.readUInt32LE(strh + 24), 4);
    assert.equal(output.readUInt32LE(strh + 32), 2);
    const strf = output.indexOf("strf") + 8;
    assert.deepEqual(output.subarray(strf, strf + 40), bitmap);
    const movi = output.indexOf("movi") + 4;
    for (const index of [0, 1]) {
      const offset = movi + index * 392;
      assert.equal(output.toString("ascii", offset, offset + 4), "00dc");
      assert.equal(output.readUInt32LE(offset + 4), 384);
      assert.deepEqual(output.subarray(offset + 8, offset + 392), raw.subarray(index * 384, (index + 1) * 384));
    }
    assert.equal(output.toString("ascii", movi + 784, movi + 788), "idx1");
    const track = parseAvi(output).tracks[0]!;
    assert.equal(track.codecDescriptions[0]!.codecName, "rawvideo");
    assert.equal(track.codecDescriptions[0]!.pixFmt, "yuv420p");
    assert.equal(track.samples.length, 2);
    assert.equal(track.duration / track.timescale, 0.5);
    assert.deepEqual(Buffer.concat(track.samples.map(sample => sample.data)), raw);
  });
}

it("rejects unrecognized headerless raw formats instead of labeling them I420", () => {
  const track = doc.tracks[0]!;
  assert.throws(() => serializeAvi({ ...doc, tracks: [{ ...track,
    codecDescriptions: [{ ...track.codecDescriptions[0]!, pixFmt: "rgb24" }] }] }), /bitmap header/);
});

it("admits AVI index storage before allocating I420 output", () => {
  for (const limits of [{ maxOutputBytes: 100 }, { maxMemoryBytes: 100 }, { maxSamplesPerTrack: 1 }]) {
    assert.throws(() => serializeAvi(doc, { limits }), /limit/);
  }
});
