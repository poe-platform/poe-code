import assert from "node:assert/strict";
import { it } from "node:test";
import { buildProbeStream } from "./probe-stream.js";

// ffprobe's compressed sample width is independent of decoded raw precision.
for (const codecName of ["aac", "mp3", "flac", "vorbis", "opus"]) {
  it(`reports zero sample width for ${codecName} regardless of decoded depth`, () => {
    for (const bitsPerSample of [undefined, 16, 24]) {
      const stream = buildProbeStream({
        id: 1, type: "audio", timescale: 48000, duration: 4800, language: "und", enabled: true
      }, { formatFourCC: codecName, codecName, bitsPerSample, bitDepthLuma: 24 }, {
        totalBytes: 100, count: 1, ticks: 4800, firstPts: 0, hasReorderedSamples: false
      }, 0, "mp4");
      assert.equal(stream.bits_per_sample, 0);
      assert.equal(stream.bits_per_raw_sample, "24");
    }
  });
}
