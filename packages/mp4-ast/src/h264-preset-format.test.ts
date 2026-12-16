import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeH264PresetTrack } from "./h264-preset.js";
import { decodeH264Samples } from "./h264.js";
import type { MediaTrack } from "./types.js";

for (const [pixelFormat, format, length] of [["yuv444p", 5, 768], ["yuv420p10le", 62, 768]] as const) {
  it(`preserves native ${pixelFormat} samples and reports the encoded format`, () => {
    const rgba = new Uint8Array(1024);
    const pixels = new Uint8Array(length);
    if (format === 62) {
      const view = new DataView(pixels.buffer);
      for (let i = 0; i < length / 2; i++) view.setUint16(i * 2, 150 + i % 200, true);
    } else for (let i = 0; i < length; i++) pixels[i] = 40 + i % 170;
    const track: MediaTrack = { id: 1, type: "video", handlerType: "vide", language: "und", enabled: true, timescale: 24, duration: 1, width: 16, height: 16,
      codecDescriptions: [], samples: [], decodedVideoFrames: [{ width: 16, height: 16,
        keyframe: true, data: rgba, ptsSeconds: 0, durationSeconds: 1 / 24,
        native: { pixels, rgba, width: 16, height: 16, format, colorspace: 5, fullRange: 0 } }]
    };
    const encoded = encodeH264PresetTrack(track, "medium", undefined, undefined, undefined, 0);
    assert.equal(encoded.codecDescriptions[0]!.pixFmt, pixelFormat);
    const frames = [...decodeH264Samples(encoded.samples, encoded.codecDescriptions, 16, 16, 24)];
    assert.deepEqual(frames[0]!.native!.pixels, pixels);
  });
}
