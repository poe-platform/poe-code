import type { PcmAudio } from "@poe-code/audio-ast";
import type { AudioMemory } from "./memory.js";

export function* statSpectrum(
  pcm: PcmAudio,
  charge: (work: number) => void,
  memory: AudioMemory
): Generator<string> {
  // stat.c uses consecutive interleaved samples, float input/powers and a
  // double-precision FFT. No window, normalization, or Nyquist bin is printed.
  const size = 4096;
  const channels = pcm.channels.length;
  const count = pcm.channels[0]!.length * channels;
  if (!count) return;
  charge(size);
  const work = memory.allocate(size * 8 * 2, () => new Float64Array(size * 2));
  const real = work.subarray(0, size), imaginary = work.subarray(size);
  const releaseText = memory.reserve(8192);
  try {
    const spacing = Math.fround(pcm.sampleRate / size);
    for (let offset = 0; offset < count; offset += size) {
      charge(size);
      imaginary.fill(0);
      for (let i = 0, reversed = 0; i < size; i++) {
        const sample = offset + i;
        const value = sample < count ? pcm.channels[sample % channels]![Math.floor(sample / channels)]! : 0;
        real[reversed] = Math.fround(Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, Math.round(value * 2 ** 31))) / 2 ** 31);
        let bit = size >> 1;
        for (; reversed & bit; bit >>= 1) reversed ^= bit;
        reversed ^= bit;
      }
      for (let width = 2; width <= size; width *= 2) {
        charge(size);
        const half = width / 2;
        for (let j = 0; j < half; j++) {
          const angle = -2 * Math.PI * j / width;
          const cosine = Math.cos(angle), sine = Math.sin(angle);
          for (let a = j; a < size; a += width) {
            const b = a + half;
            const re = real[b]! * cosine - imaginary[b]! * sine;
            const im = real[b]! * sine + imaginary[b]! * cosine;
            real[b] = real[a]! - re;
            imaginary[b] = imaginary[a]! - im;
            real[a] = real[a]! + re;
            imaginary[a] = imaginary[a]! + im;
          }
        }
      }
      // Small chunks let the caller admit report storage/output incrementally.
      for (let first = 0; first < size / 2; first += 64) {
        charge(64);
        let text = "";
        for (let bin = first; bin < first + 64; bin++) {
          const power = Math.fround(real[bin]! ** 2 + imaginary[bin]! ** 2);
          text += `${Math.fround(spacing * bin).toFixed(6)}  ${power.toFixed(6)}\n`;
        }
        yield text;
      }
    }
  } finally {
    releaseText();
    memory.free([work]);
  }
}
