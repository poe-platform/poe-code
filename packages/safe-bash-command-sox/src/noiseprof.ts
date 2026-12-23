import { AudioMemory } from "./memory.js";
import { transform } from "./rate-phase.js";
import type { PcmAudio } from "@poe-code/audio-ast";

export function noiseProfile(
  pcm: PcmAudio,
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  maxBytes: number,
  signal?: AbortSignal,
  memory = new AudioMemory()
): Uint8Array {
  // SoX averages log power from consecutive, unwindowed 2048-sample FFTs.
  // Input, power, log power and accumulated sums use single precision.
  const size = 2048, bins = size / 2 + 1;
  check(bins, pcm.channels.length);
  let length = 0;
  for (let channel = 0; channel < pcm.channels.length; channel++)
    length += `Channel ${channel}: `.length + bins * 10 - 1;
  if (length > maxBytes) throw new Error("Output byte limit exceeded");
  charge(pcm.channels[0]!.length * pcm.channels.length + length);
  let silent = true;
  for (const channel of pcm.channels) {
    for (let frame = 0; frame < channel.length; frame++) {
      if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      if (channel[frame] !== 0) silent = false;
    }
  }
  // A float power's log fits in 11 characters at six decimal places.
  const releaseText = memory.reserve(Math.min(maxBytes,
    length + (silent ? 0 : bins * 3 * pcm.channels.length)) * 2);
  let text = "";
  const storage: ArrayBufferView[] = [];
  try {
    if (silent) {
      for (let channel = 0; channel < pcm.channels.length; channel++) {
        signal?.throwIfAborted();
        charge(0);
        text += `Channel ${channel}: 0.000000${", 0.000000".repeat(bins - 1)}\n`;
      }
    } else {
      check(size * 3 + bins * 2, 1);
      charge(size * 3 + bins * 2);
      const window = memory.allocate(size * 4, () => new Float32Array(size));
      storage.push(window);
      const work = memory.allocate(size * 16, () => new Float64Array(size * 2));
      storage.push(work);
      const real = work.subarray(0, size), imaginary = work.subarray(size);
      const sum = memory.allocate(bins * 4, () => new Float32Array(bins));
      storage.push(sum);
      const counts = memory.allocate(bins * 4, () => new Uint32Array(bins));
      storage.push(counts);
      for (let channel = 0; channel < pcm.channels.length; channel++) {
        window.fill(0);
        sum.fill(0);
        counts.fill(0);
        const samples = pcm.channels[channel]!;
        for (let offset = 0; offset < samples.length; offset += size) {
          signal?.throwIfAborted();
          charge(size * Math.log2(size) * 5 + size * 3 + bins * 4);
          const count = Math.min(size, samples.length - offset);
          for (let i = 0; i < count; i++)
            window[i] = Math.min(1 - 2 ** -24, Math.floor(samples[offset + i]! * 2 ** 24 + .5) / 2 ** 24);
          // SoX's partial-window drain retains the first unused sample from
          // the preceding window, then zero-fills the rest.
          if (count < size) window.fill(0, count + 1);
          real.set(window);
          imaginary.fill(0);
          transform(real, imaginary, false);
          for (let bin = 0; bin < bins; bin++) {
            const power = Math.fround(real[bin]! ** 2 + imaginary[bin]! ** 2);
            if (power > 0) {
              sum[bin] = sum[bin]! + Math.fround(Math.log(power));
              counts[bin] = counts[bin]! + 1;
            }
          }
        }
        const header = `Channel ${channel}: `;
        if (text.length + header.length > maxBytes) throw new Error("Output byte limit exceeded");
        text += header;
        for (let bin = 0; bin < bins; bin++) {
          if (bin % 256 === 0) { signal?.throwIfAborted(); charge(0); }
          const value = counts[bin] ? Math.fround(sum[bin]! / counts[bin]!) : 0;
          const field = (bin ? ", " : "") + value.toFixed(6) + (bin === bins - 1 ? "\n" : "");
          if (text.length + field.length > maxBytes) throw new Error("Output byte limit exceeded");
          charge(field.length);
          text += field;
        }
      }
    }
    return memory.allocate(text.length, () => new TextEncoder().encode(text));
  } finally {
    releaseText();
    memory.free(storage);
  }
}
