import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { frequency } from "./parameters.js";
import { bessel, kaiserBeta } from "./kaiser.js";

export function sincAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (args.length !== 1)
    throw new Error("sinc requires FREQUENCY high-pass or -FREQUENCY low-pass with default settings");
  const highpass = !args[0]!.startsWith("-");
  const cutoff = frequency(highpass ? args[0]! : args[0]!.slice(1)) / (pcm.sampleRate / 2);
  if (cutoff <= 0 || cutoff >= 1)
    throw new Error("sinc frequency must be positive and below Nyquist");
  // SoX 14.4.2 sinc.c: default 120 dB attenuation, 5% Nyquist
  // transition width, odd-length Kaiser window and linear phase.
  const transition = .025;
  const beta = kaiserBeta(120, transition, cutoff);
  const estimate = ((.0007528358 - 1.577737e-5 * beta) * beta + .6248022) * beta + .06186902;
  const count = Math.min(32767, Math.max(11, Math.ceil(estimate / transition + 1))) | 1;
  const frames = pcm.channels[0]!.length;
  const samples = frames * pcm.channels.length;
  // Retain input as history, with one shared tap array and one output per channel.
  check(2 * samples + count, 1);
  // Bessel series has at most 32 terms. Include all tap setup, each channel's
  // convolution and zero-padded drain before allocating any filter/output state.
  charge((count + 1) * 32 + samples * count);
  signal?.throwIfAborted();
  charge(0);
  const taps = memory.allocate(count * 8, () => new Float64Array(count));
  const radius = (count - 1) / 2;
  const normalization = bessel(beta);
  for (let tap = 0; tap <= radius; tap++) {
    if (tap % 32 === 0) { signal?.throwIfAborted(); charge(0); }
    const distance = tap - radius;
    const angle = Math.PI * distance;
    const window = bessel(beta * Math.sqrt(1 - (distance / radius) ** 2)) / normalization;
    taps[tap] = (angle === 0 ? cutoff : Math.sin(cutoff * angle) / angle) * window;
    // Spectral inversion turns the low-pass kernel into its high-pass complement.
    if (highpass) taps[tap] = (distance === 0 ? 1 : 0) - taps[tap]!;
    taps[count - 1 - tap] = taps[tap]!;
  }
  let work = 0;
  const channels = pcm.channels.map((channel) => {
    signal?.throwIfAborted();
    charge(0);
    const filtered = memory.allocate(frames * 8, () => new Float64Array(frames));
    for (let frame = 0; frame < frames; frame++) {
      let value = 0;
      for (let tap = 0; tap < count; tap++) {
        if (work++ % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
        value += (channel[frame + radius - tap] ?? 0) * taps[tap]!;
      }
      // Match SoX's signed 32-bit internal sample precision, including drain.
      filtered[frame] = Math.round(value * 2 ** 31) / 2 ** 31;
    }
    return filtered;
  });
  return { ...pcm, channels };
}
