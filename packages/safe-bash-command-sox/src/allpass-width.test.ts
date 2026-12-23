import { expect, it } from "vitest";
import { filterAudio } from "./filter.js";

it.each([
  { sampleRate: 8000, channels: 1, width: "2" },
  { sampleRate: 8000, channels: 1, width: "500" },
  { sampleRate: 11025, channels: 2, width: "2" },
  { sampleRate: 11025, channels: 2, width: "500" }
])("defaults allpass width $width to Hz at $sampleRate Hz with $channels channels", ({ sampleRate, channels, width }) => {
  const pcm = {
    sampleRate,
    channels: Array.from({ length: channels }, (_, channel) => Float64Array.from({ length: 257 }, (_, frame) =>
      Math.round(((frame === channel * 7 ? 0.15 : 0)
        + 0.03 * Math.sin(2 * Math.PI * (733 + channel * 211) * frame / sampleRate)) * 2 ** 31) / 2 ** 31))
  };
  const result = filterAudio(pcm, "allpass", ["1000", width]);
  expect(result).toEqual(filterAudio(pcm, "allpass", ["1000", `${width}h`]));
  expect(result).not.toEqual(filterAudio(pcm, "allpass", ["1000", `${width}q`]));
  expect(result.sampleRate).toBe(sampleRate);
  expect(result.channels).toHaveLength(channels);
  result.channels.forEach((channel, index) => {
    expect(channel).toHaveLength(257);
    expect(channel).toEqual(filterAudio({ sampleRate, channels: [pcm.channels[index]!] }, "allpass", ["1000", width]).channels[0]);
  });
});

// First eight PCM32 samples recorded with SoX 14.4.2, -D, mono 8000 Hz.
// Input is the quantized impulse plus 733 Hz tone used above.
it.each([
  { width: "2h", expected: [321667319, 34381054, 58688429, 64075186, 48705729, 17494431, -19455102, -50131814] },
  { width: "500h", expected: [225343337, -91769979, 53207444, 137021461, 143331892, 94167213, 26823981, -28046903] },
  { width: ".5k", expected: [225343337, -91769979, 53207444, 137021461, 143331892, 94167213, 26823981, -28046903] },
  { width: "2q", expected: [225343337, -91769979, 53207444, 137021461, 143331892, 94167213, 26823981, -28046903] },
  { width: "1o", expected: [181598953, -135609839, 64184358, 153310479, 148826277, 98229890, 42940303, 2582013] }
])("preserves the recorded allpass response for explicit width $width", ({ width, expected }) => {
  const pcm = {
    sampleRate: 8000,
    channels: [Float64Array.from({ length: expected.length }, (_, frame) =>
      Math.round(((frame === 0 ? 0.15 : 0) + 0.03 * Math.sin(2 * Math.PI * 733 * frame / 8000)) * 2 ** 31) / 2 ** 31)]
  };
  const result = filterAudio(pcm, "allpass", ["1000", width]);
  expect(result.channels[0]).toHaveLength(expected.length);
  expected.forEach((sample, frame) => {
    expect(Math.abs(result.channels[0]![frame]! * 2 ** 31 - sample)).toBeLessThanOrEqual(2);
  });
});
