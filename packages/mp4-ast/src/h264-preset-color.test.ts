import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeH264PresetTrack } from "./h264-preset.js";
import { parseH264Sps } from "./codecs.js";
import type { MediaTrack } from "./types.js";

it("inherits decoded color descriptors and applies numeric output overrides before H.264 encoding", () => {
  const track: MediaTrack = { id: 1, type: "video", handlerType: "vide", language: "und", enabled: true,
    timescale: 4, duration: 1, width: 8, height: 6, samples: [],
    codecDescriptions: [{ formatFourCC: "raw ", codecName: "rawvideo", colorRange: "pc",
      colorPrimaries: "bt2020", colorTransfer: "smpte2084", colorSpace: "bt2020nc" }],
    decodedVideoFrames: [{ width: 8, height: 6, data: new Uint8Array(192), keyframe: true, ptsSeconds: 0, durationSeconds: 0.25 }]
  };
  const inherited = encodeH264PresetTrack(track, "medium").codecDescriptions[0]!;
  assert.deepEqual([inherited.colorRange, inherited.colorPrimaries, inherited.colorTransfer, inherited.colorSpace],
    ["pc", "bt2020", "smpte2084", "bt2020nc"]);
  const override = encodeH264PresetTrack({ ...track, codecDescriptions: [{ ...track.codecDescriptions[0]!,
    colorMetadata: { range: 1, primaries: 1, transfer: 2, matrix: 1 } }] }, "medium").codecDescriptions[0]!;
  const sps = parseH264Sps(override.avcC!.sps[0]!);
  assert.deepEqual([sps.colorRange, sps.colorPrimaries, sps.colorTransfer, sps.colorSpace], ["tv", "bt709", undefined, "bt709"]);
});
