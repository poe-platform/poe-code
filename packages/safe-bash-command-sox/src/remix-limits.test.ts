import { expect, it, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { processAudio } from "./process.js";

it.each([
  { frames: 1, channels: 128, maxSamples: 128, error: "Invalid remix output channels" },
  { frames: 2, channels: 64, maxSamples: 127, error: "Audio sample limit exceeded" },
  { frames: 2, channels: 2, maxSamples: 3, error: "Audio sample limit exceeded" }
])("admits $channels remix rows before allocation with $maxSamples samples", ({ frames, channels, maxSamples, error }) => {
  const input = encodeWav({ sampleRate: 8, channels: [new Float64Array(frames).fill(0.5)] });
  const args = ["remix", "-m", ...new Array<string>(channels).fill("1")];
  let allocations = 0;
  vi.stubGlobal("Array", new Proxy(Array, {
    construct(target, values) {
      allocations++;
      return Reflect.construct(target, values);
    }
  }));
  try {
    expect(() => processAudio([input], ["invalid-effect"], {}, { maxSamples })).toThrow();
    const baseline = allocations;
    allocations = 0;
    expect(() => processAudio([input], args, {}, { maxSamples })).toThrow(error);
    expect(allocations).toBe(baseline);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([1, 64])("preserves exact samples at the %i-channel boundary", (channels) => {
  const samples = Float64Array.of(0.5, -0.25);
  const input = encodeWav({ sampleRate: 8, channels: [samples] });
  const result = processAudio(
    [input], ["remix", "-m", ...new Array<string>(channels).fill("1")], {},
    { maxSamples: samples.length * channels }
  );
  const pcm = decodePcm(result.outputs[0]!);
  expect(pcm.sampleRate).toBe(8);
  expect(pcm.channels).toHaveLength(channels);
  for (const channel of pcm.channels) expect(channel).toEqual(samples);
});
