import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";

/* Coefficients and interleaved FIR from SoX 14.4.2 earwax.c.
 * Copyright (c) 2000 Edward Beingessner And Sundry Contributors.
 * This source code is freely redistributable and may be used for any purpose.
 * This copyright notice must be maintained. Edward Beingessner And Sundry
 * Contributors are not responsible for the consequences of using this software.
 */
const taps = [
  4, -6, 4, -11, -1, -5, 3, 3, -2, 5, -5, 0, 9, 1, 6, 3,
  -4, -1, -5, -3, -2, -5, -7, 1, 6, -7, 30, -29, 12, -3, -11, 4,
  -3, 7, -20, 23, 2, 0, 1, -6, -14, -5, 15, -18, 6, 7, 15, -10,
  -14, 22, -7, -2, -4, 9, 6, -12, 6, -6, 0, -11, 0, -5, 4, 0
];

export function earwaxAudio(
  pcm: PcmAudio,
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (pcm.sampleRate !== 44100 || pcm.channels.length !== 2)
    throw new Error("earwax works only with stereo audio sampled at 44100Hz");
  const frames = pcm.channels[0]!.length;
  check(frames, 2);
  check(taps.length, 1);
  charge(taps.length + frames * 2 * taps.length);
  signal?.throwIfAborted();
  charge(0);
  const history = memory.allocate(taps.length * 8, () => new Float64Array(taps.length));
  const channels = [memory.allocate(frames * 8, () => new Float64Array(frames)), memory.allocate(frames * 8, () => new Float64Array(frames))];
  let position = 0;
  for (let sample = 0; sample < frames * 2; sample++) {
    if (sample % 256 === 0) { signal?.throwIfAborted(); charge(0); }
    const channel = sample % 2;
    const frame = Math.floor(sample / 2);
    // Upstream divides signed int32 input by 64, truncating toward zero.
    history[position] = Math.trunc(pcm.channels[channel]![frame]! * 33554432);
    let value = 0;
    for (let tap = 0; tap < taps.length; tap++)
      value += history[(position - tap + taps.length) % taps.length]! * taps[tap]!;
    channels[channel]![frame] = value / 2147483648;
    position = (position + 1) % taps.length;
  }
  // No drain: retain exactly the input frame count.
  return { ...pcm, channels };
}
