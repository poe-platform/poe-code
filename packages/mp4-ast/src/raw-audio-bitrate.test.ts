import assert from "node:assert/strict";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";

// Recorded FFprobe 5.1.4 results; FFmpeg n7.0.2 demux.c uses microsecond duration.
for (const [format, width, shortRate, longRate] of [
  ["s16le", 2, "705336", "705602"],
  ["s24be", 3, "1058004", "1058403"],
  ["u8", 1, "352668", "352801"],
  ["f32le", 4, "1410672", "1411204"],
  ["alaw", 1, "352668", "352801"],
  ["mulaw", 1, "352668", "352801"]
] as const) {
  for (const [samples, duration, bitRate] of [
    [19, "0.000431", shortRate], [4113, "0.093265", longRate]
  ] as const) {
    it(`reports ${format} format bitrate for ${samples} samples without decoding`, () => {
      const probe = rawAudioAsts().find(plugin => plugin.id === format)!.probe(new Uint8Array(samples * width), {
        decodeAudio: false, limits: { maxMemoryBytes: 0 }
      });
      assert.equal(probe.format.duration, duration);
      assert.equal(probe.format.size, String(samples * width));
      assert.equal(probe.format.bit_rate, bitRate);
      assert.equal(probe.streams[0]!.bit_rate, String(44100 * width * 8));
    });
  }
}

it("preserves the bitrate fallback when raw audio duration rounds to zero", () => {
  const ast = rawAudioAsts().find(plugin => plugin.id === "s16le")!;
  for (const size of [0, 2]) {
    const probe = ast.probe(new Uint8Array(size), { decodeAudio: false, sampleRate: 3000000 });
    assert.equal(probe.format.duration, "0.000000");
    assert.equal(probe.format.bit_rate, size === 0 ? "0" : "48000000");
  }
});
