import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric } from "./parameters.js";

export function firAudio(
  pcm: PcmAudio,
  args: readonly string[] | Uint8Array,
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (args instanceof Uint8Array) {
    // Count before allocating taps; scan again to fill the admitted tap buffer
    // without retaining a second array of coefficients or token strings.
    charge(args.length * 2);
    const releaseText = memory.reserve(args.length * 4);
    try {
      const text = new TextDecoder().decode(args);
      let offset = 0;
      const next = () => {
        let start = -1;
        while (offset < text.length) {
          if (offset % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
          const code = text.charCodeAt(offset++);
          if (code === 32 || (code >= 9 && code <= 13)) {
            if (start >= 0) return text.slice(start, offset - 1);
          } else if (start < 0) start = offset - 1;
        }
        return start < 0 ? undefined : text.slice(start);
      };
      let count = 0;
      while (next() !== undefined) count++;
      if (!count) throw new Error("Missing fir coefficients");
      offset = 0;
      return convolve(pcm, count, () => numeric(next(), "fir coefficient"), check, charge, signal, memory);
    } finally {
      releaseText();
    }
  }
  // SoX treats zero/one operand as stdin/a coefficient file, not inline taps.
  if (args.length < 2) throw new Error("fir requires inline coefficients or a coefficient file; stdin is unsupported");
  return convolve(pcm, args.length, (tap) => numeric(args[tap], "fir coefficient"), check, charge, signal, memory);
}

export function hilbertAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  let count = Math.floor(pcm.sampleRate / 76.5 + 2);
  count += 1 - count % 2;
  if (args.length) {
    if (args.length !== 2 || args[0] !== "-n") throw new Error("hilbert accepts only -n TAPS");
    count = numeric(args[1], "hilbert taps");
    if (!Number.isInteger(count) || count < 3 || count > 32767 || count % 2 !== 1)
      throw new Error("hilbert requires an odd tap count from 3 to 32767");
  }
  return convolve(pcm, count, (tap) => {
    const offset = tap - Math.floor(count / 2);
    if (offset % 2 === 0) return 0;
    // SoX 14.4.2 hilbert.c: ideal Hilbert impulse under a Blackman window.
    const phase = 2 * Math.PI * tap / (count - 1);
    const window = .42 - .5 * Math.cos(phase) + .08 * Math.cos(2 * phase);
    return 2 / (Math.PI * offset) * window;
  }, check, charge, signal, memory);
}

export function convolve(
  pcm: PcmAudio,
  count: number,
  coefficient: (tap: number) => number,
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  const frames = pcm.channels[0]!.length;
  check(frames, pcm.channels.length);
  check(count, 1);
  // Direct convolution reuses the input as history and computes only retained
  // output frames, including their zero-padded drain. No separate delay buffer.
  charge(count + frames * pcm.channels.length * count);
  signal?.throwIfAborted();
  charge(0);
  const taps = memory.allocate(count * 8, () => new Float64Array(count));
  for (let tap = 0; tap < taps.length; tap++) {
    if (tap % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
    taps[tap] = coefficient(tap);
  }
  // SoX 14.4.2 fir.c sets post_peak=floor(N/2); dft_filter.c shifts
  // coefficients by -(N-1), giving this lookahead, including even tap counts.
  const lookahead = taps.length - 1 - Math.floor(taps.length / 2);
  let work = 0;
  const channels = pcm.channels.map((channel) => {
    const filtered = memory.allocate(frames * 8, () => new Float64Array(frames));
    for (let frame = 0; frame < frames; frame++) {
      let value = 0;
      for (let tap = 0; tap < taps.length; tap++) {
        if (work++ % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
        value += (channel[frame + lookahead - tap] ?? 0) * taps[tap]!;
      }
      // dft_filter.c emits signed PCM32 via lsx_save_samples. Keep the
      // convolution sum precise, then round before the next effect consumes it.
      // The caller retains clipping and its diagnostic accounting.
      const sample = value * 2 ** 31;
      filtered[frame] = Math.trunc(sample + Math.sign(sample) * .5) / 2 ** 31;
    }
    return filtered;
  });
  return { ...pcm, channels };
}
