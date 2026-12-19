import assert from "node:assert/strict";
import { it } from "node:test";
import { parseH264Sps } from "./codecs.js";
import { encodeH264PresetTrack } from "./h264-preset.js";
import { MediaBudgetTracker, type MediaTrack } from "./types.js";

const track: MediaTrack = {
  id: 1, type: "video", handlerType: "vide", language: "und", enabled: true, timescale: 4, duration: 8, width: 32, height: 32, samples: [], codecDescriptions: [],
  decodedVideoFrames: Array.from({ length: 8 }, (_, i) => ({
    width: 32, height: 32, keyframe: i == 0, ptsSeconds: i / 4, durationSeconds: 1 / 4,
    data: new Uint8Array(32 * 32 * 4).fill(32 + i * 12)
  }))
};

it("forwards the reference count into the encoded SPS", () => {
  for (const refs of [1, 5]) {
    const encoded = encodeH264PresetTrack(track, "medium", undefined, undefined, 0, undefined, undefined, undefined, undefined, undefined, refs);
    assert.equal(encoded.samples.length, 8);
    assert.equal(parseH264Sps(encoded.codecDescriptions[0]!.avcC!.sps[0]!).maxNumRefFrames, refs);
  }
});

it("retains memory and sample limits with explicit reference counts", () => {
  assert.throws(() => encodeH264PresetTrack(track, "medium", new MediaBudgetTracker({ maxMemoryBytes: 1 }), undefined, 0,
    undefined, undefined, undefined, undefined, undefined, 16), /memory/i);
  assert.throws(() => encodeH264PresetTrack(track, "medium", new MediaBudgetTracker({ maxSamplesPerTrack: 1 }), undefined, 0,
    undefined, undefined, undefined, undefined, undefined, 1), /sample/i);
});
