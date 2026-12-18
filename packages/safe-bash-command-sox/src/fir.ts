import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric } from "./parameters.js";

export function firAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal
): PcmAudio {
  // SoX treats zero/one operand as stdin/a coefficient file, not inline taps.
  if (args.length < 2) throw new Error("fir requires at least two inline coefficients; coefficient files and stdin are unsupported");
  const frames = pcm.channels[0]!.length;
  check(frames, pcm.channels.length);
  check(args.length, 1);
  // Direct convolution reuses the input as history and computes only retained
  // output frames, including their zero-padded drain. No separate delay buffer.
  charge(args.length + frames * pcm.channels.length * args.length);
  signal?.throwIfAborted();
  const taps = new Float64Array(args.length);
  for (let tap = 0; tap < taps.length; tap++) {
    if (tap % 1024 === 0) signal?.throwIfAborted();
    taps[tap] = numeric(args[tap], "fir coefficient");
  }
  // SoX 14.4.2 fir.c sets post_peak=floor(N/2); dft_filter.c shifts
  // coefficients by -(N-1), giving this lookahead, including even tap counts.
  const lookahead = taps.length - 1 - Math.floor(taps.length / 2);
  let work = 0;
  const channels = pcm.channels.map((channel) => {
    const filtered = new Float64Array(frames);
    for (let frame = 0; frame < frames; frame++) {
      let value = 0;
      for (let tap = 0; tap < taps.length; tap++) {
        if (work++ % 1024 === 0) signal?.throwIfAborted();
        value += (channel[frame + lookahead - tap] ?? 0) * taps[tap]!;
      }
      filtered[frame] = value;
    }
    return filtered;
  });
  return { ...pcm, channels };
}
