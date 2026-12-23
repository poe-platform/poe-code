import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric } from "./parameters.js";

// Freeverb's parallel damped combs followed by four all-pass diffusers.
export function reverbAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory(),
  warn?: (message: string) => void
): PcmAudio {
  const wetOnly = args[0] === "-w" || args[0] === "--wet-only";
  const values = args.slice(wetOnly ? 1 : 0);
  if (values.length > 6) throw new Error("Too many reverb parameters");
  const [reverberance, damping, room, stereo, delay, gain] = [50, 50, 100, 100, 0, 0].map(
    (fallback, i) => {
      const value = values[i] === undefined ? fallback : numeric(values[i], "reverb parameter");
      if (value < (i === 5 ? -10 : 0) || value > (i === 4 ? 500 : i === 5 ? 10 : 100))
        throw new Error("Invalid reverb parameter");
      return value;
    }
  ) as [number, number, number, number, number, number];
  if (pcm.channels.length > 2 && stereo !== 0)
    warn?.("stereo-depth not applicable with >2 channels");
  const depth = pcm.channels.length > 2 ? 0 : stereo / 100;
  const outputs = depth ? 2 : pcm.channels.length;
  const length = pcm.channels[0]!.length;
  check(length, outputs);
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const allpasses = [225, 341, 441, 556];
  const scale = pcm.sampleRate / 44100;
  // Preserve SoX's division-before-multiplication rounding at half-sample boundaries.
  const delayFrames = Math.round((delay / 1000) * pcm.sampleRate);
  const lengths = (right: number) =>
    [...combs, ...allpasses].map((size, i) =>
      Math.max(
        1,
        Math.round(
          (size + (i % 2 ? -12 : 12) * right * depth) *
            scale *
            (i < 8 ? 0.1 + (0.9 * room) / 100 : 1)
        )
      )
    );
  const filterSamples = Array.from({ length: depth ? 2 : 1 }, (_, c) =>
    lengths(c).reduce((a, b) => a + b, 0)
  ).reduce((a, b) => a + b, 0);
  // Account for the retained input, output, delay lines and eight comb states
  // per bank together. Predelay reads the retained input without a new buffer.
  const state = (filterSamples + 8 * (depth ? 2 : 1)) * pcm.channels.length;
  check(length * (pcm.channels.length + outputs) + state, 1);
  charge(length * (pcm.channels.length * ((depth ? 2 : 1) * 12 + 1) + outputs) + state);
  signal?.throwIfAborted();
  charge(0);
  // SoX 14.4.2 SOX_SAMPLE_TO_FLOAT_32BIT rounds signed PCM32 to a
  // 128-unit grid. Quantize the retained input once for both dry and wet paths.
  for (const channel of pcm.channels) {
    for (let i = 0; i < length; i++) {
      if (i % 256 === 0) { signal?.throwIfAborted(); charge(0); }
      channel[i] = Math.floor((Math.trunc(channel[i]! * 2 ** 31) + 64) / 128) / 2 ** 24;
    }
  }
  const feedback = Math.fround(
    1 - Math.exp(Math.log(0.7) + (reverberance / 100) * (Math.log(0.02) - Math.log(0.7)))
  );
  const damp = Math.fround(0.2 + (0.3 * damping) / 100);
  const wetGain = Math.fround(0.015 * 10 ** (gain / 20));
  const output = Array.from({ length: outputs }, (_, c) =>
    wetOnly ? memory.allocate(length * 8, () => new Float64Array(length)) : memory.allocate(length * 8, () => pcm.channels[Math.min(c, pcm.channels.length - 1)]!.slice())
  );
  for (let c = 0; c < pcm.channels.length; c++) {
    for (let side = 0; side < (depth ? 2 : 1); side++) {
      const filters = lengths(side).map((size) => {
        signal?.throwIfAborted();
        charge(0);
        return { buffer: memory.allocate(size * 4, () => new Float32Array(size)), index: 0, state: 0 };
      });
      const target = output[depth ? side : c]!;
      for (let i = 0; i < length; i++) {
        if (i % 256 === 0) { signal?.throwIfAborted(); charge(0); }
        const input = pcm.channels[c]![i - delayFrames] ?? 0;
        let wet = 0;
        for (let j = 7; j >= 0; j--) {
          const filter = filters[j]!,
            value = filter.buffer[filter.index]!;
          filter.state = Math.fround(value + Math.fround(Math.fround(filter.state - value) * damp));
          filter.buffer[filter.index] = Math.fround(input + Math.fround(filter.state * feedback));
          filter.index = (filter.index + 1) % filter.buffer.length;
          wet = Math.fround(wet + value);
        }
        for (let j = 11; j >= 8; j--) {
          const filter = filters[j]!,
            value = filter.buffer[filter.index]!;
          filter.buffer[filter.index] = Math.fround(wet + Math.fround(value * 0.5));
          filter.index = (filter.index + 1) % filter.buffer.length;
          wet = Math.fround(value - wet);
        }
        target[i] =
          target[i]! + Math.fround(wet * wetGain) / (depth && pcm.channels.length === 2 ? 2 : 1);
      }
      memory.free(filters.map(filter => filter.buffer));
    }
  }
  // No drain: preserve the input frame count, as in the SoX handler.
  return { ...pcm, channels: output };
}
