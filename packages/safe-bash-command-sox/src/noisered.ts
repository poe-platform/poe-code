import { AudioMemory } from "./memory.js";
import { transformSpectrum } from "./spectrum.js";
import type { PcmAudio } from "@poe-code/audio-ast";

// Spectral gate, smoothing and overlap follow SoX 14.4.2 noisered.c:
// Written by Ian Turner (vectro@vectro.org). Copyright 1999 Ian Turner.
// This source code is freely redistributable and may be used for any purpose.
// This copyright notice must be maintained. Authors are not responsible for
// the consequences of using this software.
const windowSize = 2048;
const hop = windowSize / 2;
const bins = hop + 1;

export function reduceNoise(
  pcm: PcmAudio,
  profile: Uint8Array,
  amount: number,
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (pcm.channels.length !== 1) throw new Error("noisered supports only mono audio");
  const input = pcm.channels[0]!;
  const frames = Math.max(0, input.length - hop);
  check(input.length + frames, 1);
  charge(profile.length + input.length + frames);
  const releaseText = memory.reserve(profile.length * 4);
  let storage: Float64Array | undefined;
  try {
    const text = new TextDecoder().decode(profile).trim();
    if (!text.startsWith("Channel 0:")) throw new Error("Invalid noisered profile");
    let offset = "Channel 0:".length;
    for (let bin = 0; bin < bins; bin++) {
      if (bin % 256 === 0) { signal?.throwIfAborted(); charge(0); }
      const comma = text.indexOf(",", offset);
      if ((bin < bins - 1) !== (comma >= 0)) throw new Error("Invalid noisered profile bin count");
      const value = text.slice(offset, comma < 0 ? text.length : comma).trim();
      if (!value || !Number.isFinite(Math.fround(Number(value)))) throw new Error("Invalid noisered profile value");
      offset = comma + 1;
    }
    let nonzero = false;
    for (let frame = 0; frame < input.length; frame++) {
      if (frame % hop === 0) { signal?.throwIfAborted(); charge(0); }
      nonzero ||= input[frame] !== 0;
    }
    signal?.throwIfAborted();
    charge(0);
    // Silence needs no spectral state, preserving the small-input fast path.
    if (!nonzero)
      return { ...pcm, channels: [memory.allocate(frames * 8, () => new Float64Array(frames))] };

    const storageSamples = 5 * windowSize + hop + 2 * bins;
    check(input.length + frames + storageSamples, 1);
    // Admit all fixed setup before allocation, even when drain emits no samples.
    charge(profile.length + storageSamples);
    signal?.throwIfAborted();
    storage = memory.allocate(storageSamples * 8, () => new Float64Array(storageSamples));
    let cursor = 0;
    const take = (length: number) => {
      const view = storage!.subarray(cursor, cursor + length);
      cursor += length;
      return view;
    };
    const hann = take(windowSize), real = take(windowSize), imaginary = take(windowSize);
    const powerReal = take(windowSize), powerImaginary = take(windowSize), overlap = take(hop);
    const gate = take(bins), smoothing = take(bins);
    offset = "Channel 0:".length;
    for (let bin = 0; bin < bins; bin++) {
      if (bin % 256 === 0) { signal?.throwIfAborted(); charge(0); }
      const comma = text.indexOf(",", offset);
      gate[bin] = Math.fround(Number(text.slice(offset, comma < 0 ? text.length : comma)));
      offset = comma + 1;
    }
    releaseText();
    for (let i = 0; i < windowSize; i++) {
      if (i % hop === 0) { signal?.throwIfAborted(); charge(0); }
      hann[i] = .5 - .5 * Math.cos(2 * Math.PI * i / (windowSize - 1));
    }
    const output = memory.allocate(frames * 8, () => new Float64Array(frames));
    const level = Math.fround(amount);
    for (let start = 0; start < frames; start += hop) {
      signal?.throwIfAborted();
      charge(8 * windowSize + 4 * bins);
      for (let i = 0; i < windowSize; i++) {
        // SOX_SAMPLE_TO_FLOAT_32BIT rounds PCM32 onto a 128-unit grid.
        real[i] = Math.fround(Math.min(2147483520,
          Math.floor((input[start + i] ?? 0) * 16777216 + .5) * 128) / 2147483648);
        powerReal[i] = Math.fround(real[i]! * hann[i]!);
      }
      transformSpectrum(real, imaginary, windowSize, charge, signal);
      transformSpectrum(powerReal, powerImaginary, windowSize, charge, signal);
      for (let bin = 0; bin < bins; bin++) {
        const power = Math.fround(powerReal[bin]! ** 2 + powerImaginary[bin]! ** 2);
        const open = power !== 0 && Math.fround(Math.log(power)) < gate[bin]! + level * 8 ? 0 : 1;
        smoothing[bin] = Math.fround(.5 * open + .5 * smoothing[bin]!);
      }
      // Suppress isolated newly opened bins (SoX's "tinkle bells" filter).
      for (let bin = 2; bin < bins - 2; bin++) {
        if (smoothing[bin]! >= .5 && smoothing[bin]! <= .55 &&
            smoothing[bin - 1]! < .1 && smoothing[bin - 2]! < .1 &&
            smoothing[bin + 1]! < .1 && smoothing[bin + 2]! < .1)
          smoothing[bin] = 0;
      }
      for (let i = 0; i < windowSize; i++) {
        const gain = smoothing[Math.min(i, windowSize - i)]!;
        real[i] = Math.fround(Math.fround(real[i]!) * gain);
        imaginary[i] = Math.fround(Math.fround(imaginary[i]!) * gain);
      }
      transformSpectrum(real, imaginary, windowSize, charge, signal, true);
      for (let i = 0; i < windowSize; i++)
        real[i] = Math.fround(Math.fround(real[i]!) * hann[i]!);
      const count = Math.min(hop, frames - start);
      for (let i = 0; i < count; i++) {
        const sample = Math.fround(real[i]! + overlap[i]!);
        output[start + i] = Math.max(-2147483648, Math.min(2147483647,
          Math.trunc(sample * 2147483648))) / 2147483648;
      }
      overlap.set(real.subarray(hop));
    }
    return { ...pcm, channels: [output] };
  } finally {
    releaseText();
    if (storage) memory.free([storage]);
  }
}
