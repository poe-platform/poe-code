import type { PcmAudio } from "@poe-code/audio-ast";
import { AudioMemory } from "./memory.js";
import { numeric } from "./parameters.js";
import { transform } from "./rate-phase.js";
import { position } from "./selection.js";

// Pitch-shifting algorithm: COPYRIGHT 1999-2006 Stephan M. Bernsee
// <smb [AT] dspdimension [DOT] com>, under the Wide Open License (WOL):
// Permission to use, copy, modify, distribute and sell this software and its
// documentation for any purpose is hereby granted without fee, provided that
// the above copyright notice and this license appear in all source copies.
// THIS SOFTWARE IS PROVIDED "AS IS" WITHOUT EXPRESS OR IMPLIED WARRANTY OF
// ANY KIND. See http://www.dspguru.com/wol.htm for more information.
//
// Phase-vocoder pitch shifting with SoX 14.4.2's Hann windows, cosine bend
// envelope, float phase history and untrimmed FIFO latency. Processing is in
// place: each input sample enters the FIFO before its output replaces it.
export function bendAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  memory = new AudioMemory()
): number {
  const frames = pcm.channels[0]!.length;
  let previous = 0;
  let shift = 1;
  const bends = args.map((argument) => {
    const parts = argument.split(",");
    if (parts.length !== 3) throw new Error("Invalid bend: expected start,cents,end");
    const points = [parts[0]!, parts[2]!].map((text) => {
      const value = position("=+-".includes(text[0] ?? "") ? text : "+" + text,
        pcm.sampleRate, previous, frames);
      if (value < previous) throw new Error("Bend positions must be increasing");
      previous = value;
      return value;
    });
    const cents = numeric(parts[1], "bend cents");
    shift *= 2 ** (cents / 1200);
    if (!cents || !Number.isFinite(Math.fround(shift)) || Math.fround(shift) <= 0)
      throw new Error("Invalid bend cents");
    return { start: points[0]!, end: points[1]!, cents };
  });
  // SoX bypasses the vocoder entirely when every bend has zero width.
  if (!bends.some(({ start, end }) => end > start)) return 0;

  let size = 2;
  for (let n = Math.floor(pcm.sampleRate / 25 + .5); n > 2; n = Math.floor(n / 2)) size *= 2;
  const oversample = 16;
  const step = Math.floor(size / oversample);
  if (!step || size > 8192) throw new Error("Unsupported bend sample rate");
  const half = size / 2;
  const latency = size - step;
  const bins = half + 1;
  const stateSize = size * 2 + step * 2 + bins * 4;
  check(stateSize + size * 3, 1);
  charge((Math.floor(frames / step) * (size * Math.log2(size) * 10 + size * 50) +
    frames + stateSize) * pcm.channels.length + size);
  const state = memory.allocate(stateSize * 4, () => new Float32Array(stateSize));
  const input = state.subarray(0, size);
  const output = state.subarray(size, size + step);
  const accum = state.subarray(size + step, size * 2 + step * 2);
  const phasesStart = size * 2 + step * 2;
  const lastPhase = state.subarray(phasesStart, phasesStart + bins);
  const sumPhase = state.subarray(phasesStart + bins, phasesStart + bins * 2);
  const magnitude = state.subarray(phasesStart + bins * 2, phasesStart + bins * 3);
  const frequency = state.subarray(phasesStart + bins * 3);
  const real = memory.allocate(size * 8, () => new Float64Array(size));
  const imaginary = memory.allocate(size * 8, () => new Float64Array(size));
  const window = memory.allocate(size * 8, () => Float64Array.from(
    { length: size }, (_, k) => .5 - .5 * Math.cos(2 * Math.PI * k / size)
  ));
  const binFrequency = pcm.sampleRate / size;
  const expectedPhase = 2 * Math.PI * step / size;
  let completed = 0;
  for (const channel of pcm.channels) {
    charge(0);
    state.fill(0);
    let rover = latency;
    let bendIndex = 0;
    let baseShift = 1;
    let pitch = 1;
    for (let frame = 0; frame < frames; frame++) {
      input[rover] = Math.floor(channel[frame]! * 2 ** 24 + .5) / 2 ** 24;
      const sample = output[rover - latency]! * 2 ** 31;
      channel[frame] = Math.trunc(sample) / 2 ** 31;
      if (++rover < size) continue;
      charge(0);
      rover = latency;
      let bend = bends[bendIndex];
      if (bend && frame + 1 >= bend.end) {
        baseShift *= 2 ** (bend.cents / 1200);
        pitch = Math.fround(baseShift);
        bend = bends[++bendIndex];
      }
      if (bend && frame + 1 >= bend.start) {
        const progress = (frame + 1 - bend.start) / (bend.end - bend.start);
        pitch = Math.fround(baseShift * 2 ** ((1 - Math.cos(Math.PI * progress)) * bend.cents / 2400));
      }
      for (let k = 0; k < size; k++) real[k] = input[k]! * window[k]!;
      imaginary.fill(0);
      transform(real, imaginary, false);
      magnitude.fill(0);
      frequency.fill(0);
      for (let k = 0; k < bins; k++) {
        const phase = Math.atan2(imaginary[k]!, real[k]!);
        let delta = phase - lastPhase[k]! - k * expectedPhase;
        lastPhase[k] = phase;
        let turns = Math.trunc(delta / Math.PI);
        turns += turns >= 0 ? turns & 1 : -(turns & 1);
        delta -= Math.PI * turns;
        const target = Math.trunc(Math.fround(k * pitch));
        if (target < bins) {
          magnitude[target] = magnitude[target]! + Math.fround(
            2 * Math.sqrt(real[k]! * real[k]! + imaginary[k]! * imaginary[k]!)
          );
          frequency[target] = Math.fround(k * binFrequency +
            oversample * delta / (2 * Math.PI) * binFrequency) * pitch;
        }
      }
      for (let k = 0; k < bins; k++) {
        const delta = 2 * Math.PI * ((frequency[k]! - k * binFrequency) / binFrequency) /
          oversample + k * expectedPhase;
        sumPhase[k] = sumPhase[k]! + delta;
        real[k] = magnitude[k]! * Math.cos(sumPhase[k]!);
        imaginary[k] = magnitude[k]! * Math.sin(sumPhase[k]!);
      }
      real.fill(0, bins);
      imaginary.fill(0, bins);
      transform(real, imaginary, true);
      charge(0);
      for (let k = 0; k < size; k++)
        accum[k] = accum[k]! + 4 * window[k]! * real[k]! / oversample;
      output.set(accum.subarray(0, step));
      accum.copyWithin(0, step);
      input.copyWithin(0, step);
    }
    completed = bendIndex;
  }
  memory.free([state, real, imaginary, window]);
  return bends.length - completed;
}
