import type { PcmAudio } from "@poe-code/audio-ast";
import { bessel, kaiserBeta } from "./kaiser.js";
import type { AudioMemory } from "./memory.js";

/** The 2x prefilter and fractional stage share only a short rolling window.
 * The fractional stage's negative-time input is zero, not the prefilter's
 * pre-ringing. Keeping that boundary is essential for samples near time zero.
 */
export function stagedRate(
  pcm: PcmAudio, rate: number, length: number, numerator: number,
  bits: number, passband: number, stopband: number,
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void, memory: AudioMemory
): PcmAudio {
  const step = 2 * pcm.sampleRate / rate;
  const upsample = step < 2;
  const attenuation = (bits + 2) * 20 * Math.log10(2);
  const scale = Math.max(2, step);
  const cutoff = (stopband + passband) / (2 * scale);
  const transition = (stopband - passband) / (2 * scale);
  const beta = kaiserBeta(attenuation, transition, cutoff);
  const estimate = (value: number) =>
    ((0.0007528358 - 1.577737e-5 * value) * value + 0.6248022) * value + 0.06186902;
  const radius = 2 * Math.floor((Math.ceil(estimate(beta) / transition + 1) + 2) / 4);
  check(2 * radius + 1, 1);
  charge((2 * radius + 1) * 32);
  const normalization = bessel(beta);
  const filter = memory.allocate((2 * radius + 1) * 8, () =>
    Float64Array.from({ length: 2 * radius + 1 }, (_, i) => {
      if (i % 256 === 0) charge(0);
      const distance = i - radius, angle = Math.PI * distance;
      return 2 * (angle === 0 ? cutoff : Math.sin(cutoff * angle) / angle)
        * bessel(beta * Math.sqrt(Math.max(0, 1 - (distance / (radius + .5)) ** 2))) / normalization;
    }));

  // SoX sizes the fractional filter on its phase lattice, then rounds the
  // downsampling stage to an even number of coefficients.
  const mult = upsample ? 1 : 1 / step;
  const end = upsample ? 1.5 : 2 - mult;
  const start = bits === 16 ? (upsample ? .15 : mult * .5 - .125)
    : end - (end - .074 - passband * (upsample ? .426 : mult * .852)) * (.00813 * bits + .973);
  const fractionalCutoff = (start + end) / 2;
  const fractionalTransition = (end - start) / 2;
  const fractionalBeta = bits === 16 && upsample ? 11.28
    : kaiserBeta(attenuation, fractionalTransition, fractionalCutoff);
  let phases = numerator / (numerator % 2 === 0 ? 2 : 1);
  if (phases > 2048) {
    const interpolation = upsample
      ? (bits === 28 ? 10 : bits === 20 ? 11 : 8)
      : (bits === 28 ? 10.5 : bits === 20 ? 12.4 : 7.2);
    phases = 2 ** Math.ceil(interpolation + Math.log2(mult));
  }
  const sizingPhases = Math.max(19, phases);
  let count = bits === 16 && upsample ? 11
    : Math.floor(Math.ceil(estimate(fractionalBeta) * sizingPhases / fractionalTransition + 1)
    / sizingPhases) + 1;
  if (!upsample) count += count % 2;
  if (count % 2 && phases % 2) phases *= 2;
  const fractionalRadius = count / 2 - 1 / phases;
  const windowRadius = fractionalRadius + (attenuation < 120 ? .63 : .75) / phases;
  const fractionalNormalization = bessel(fractionalBeta);
  check(count, 1);
  const generated = length ? Math.floor((length - 1) * step + fractionalRadius) + 1 : 0;
  charge(generated * (radius + 1) * pcm.channels.length
    + length * count * (pcm.channels.length + 32));
  const ring = pcm.channels.map(() => memory.allocate(count * 8, () => new Float64Array(count)));
  const output = pcm.channels.map(() => memory.allocate(length * 8, () => new Float64Array(length)));
  let next = 0;
  for (let i = 0; i < length; i++) {
    if (i % 256 === 0) charge(0);
    const position = i * step;
    const first = Math.max(0, Math.ceil(position - fractionalRadius));
    const last = Math.floor(position + fractionalRadius);
    for (; next <= last; next++) {
      if (next % 256 === 0) charge(0);
      const slot = next % count;
      for (const channel of ring) channel[slot] = 0;
      for (let j = Math.max(0, Math.ceil((next - radius) / 2));
        j <= Math.min(pcm.channels[0]!.length - 1, Math.floor((next + radius) / 2)); j++) {
        const coefficient = filter[next - 2 * j + radius]!;
        for (let c = 0; c < ring.length; c++)
          ring[c]![slot] = ring[c]![slot]! + pcm.channels[c]![j]! * coefficient;
      }
    }
    for (let j = first; j <= last; j++) {
      const distance = j - position, angle = Math.PI * distance;
      const coefficient = (angle === 0 ? fractionalCutoff : Math.sin(fractionalCutoff * angle) / angle)
        * bessel(fractionalBeta * Math.sqrt(Math.max(0, 1 - (distance / windowRadius) ** 2)))
        / fractionalNormalization;
      for (let c = 0; c < output.length; c++)
        output[c]![i] = output[c]![i]! + ring[c]![j % count]! * coefficient;
    }
  }
  memory.free([filter, ...ring]);
  return { sampleRate: rate, channels: output };
}
