import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeH264PresetTrack } from "./h264-preset.js";
import { parseH264Sps } from "./codecs.js";
import type { MediaTrack } from "./types.js";

it("propagates the requested H.264 level to encoded track metadata and SPS", () => {
  const track: MediaTrack = {
    id: 1, type: "video", handlerType: "vide", language: "und", enabled: true,
    timescale: 4, duration: 1, width: 32, height: 32, samples: [], codecDescriptions: [],
    decodedVideoFrames: [{ width: 32, height: 32, keyframe: true, ptsSeconds: 0, durationSeconds: 0.25,
      data: new Uint8Array(32 * 32 * 4).fill(128) }]
  };
  const encoded = encodeH264PresetTrack(track, "medium", undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, "3.0");
  assert.equal(encoded.samples.length, 1);
  const description = encoded.codecDescriptions[0]!;
  assert.equal(description.level, 30);
  assert.equal(description.avcC!.levelIdc, 30);
  assert.equal(parseH264Sps(description.avcC!.sps[0]!).levelIdc, 30);
});
