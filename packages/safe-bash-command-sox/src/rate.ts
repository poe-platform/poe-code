import { AudioMemory } from "./memory.js";
import { bessel, kaiserBeta } from "./kaiser.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { frequency, numeric } from "./parameters.js";
import { phaseFilter } from "./rate-phase.js";
import { stagedRate } from "./rate-staged.js";

interface RateOptions {
  rate: number;
  quality?: string;
  phase?: number;
  bandwidth?: number;
  aliasing?: boolean;
}

export function rateOptions(args: readonly string[], defaultRate: number): RateOptions {
  let quality = "h",
    phase = 50,
    bandwidth: number | undefined,
    aliasing = false,
    index = 0;
  while (args[index]?.startsWith("-")) {
    const option = args[index++]!;
    if (option === "--") break;
    for (let at = 1; at < option.length; at++) {
      const flag = option[at]!;
      if ("qlmhv".includes(flag)) quality = flag;
      else if (flag === "M") phase = 0;
      else if (flag === "I") phase = 25;
      else if (flag === "L") phase = 50;
      else if (flag === "s") bandwidth = 99;
      else if (flag === "a") aliasing = true;
      else if (flag === "p" || flag === "b") {
        const value = numeric(option.slice(at + 1) || args[index++], "rate option");
        if (flag === "p") phase = value;
        else bandwidth = value;
        break;
      } else throw new Error("Invalid rate option");
    }
  }
  if (phase < 0 || phase > 100 || (bandwidth !== undefined && (bandwidth < 74 || bandwidth > 99.7)))
    throw new Error("Invalid rate phase or bandwidth");
  if ((quality === "q" || quality === "l") && (phase !== 50 || bandwidth !== undefined || aliasing))
    throw new Error("Rate overrides not allowed with this quality");
  if (aliasing && bandwidth !== undefined && bandwidth < 85)
    throw new Error("Rate bandwidth with aliasing must be at least 85%");
  if (args.length - index > 1) throw new Error("Invalid rate arguments");
  const rate = args[index] === undefined ? defaultRate : frequency(args[index]);
  return { rate, quality, phase, ...(bandwidth !== undefined && { bandwidth }), aliasing };
}

export function rateAudio(
  pcm: PcmAudio,
  { rate, quality = "h", phase = 50, bandwidth = 95, aliasing = false }: RateOptions,
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  extraRejection = 0,
  memory = new AudioMemory()
): PcmAudio {
  if (!Number.isInteger(rate) || rate < 1 || rate > 0xffffffff)
    throw new Error("Invalid sample rate");
  // SoX drains by dividing by its stored input/output factor before rounding.
  // Multiplying by the output rate first can turn a value just below .5 into .5.
  const length = Math.trunc(pcm.channels[0]!.length / (pcm.sampleRate / rate) + 0.5);
  check(length);
  if (rate === pcm.sampleRate) return pcm;
  let divisor = pcm.sampleRate,
    remainder = rate;
  while (remainder) [divisor, remainder] = [remainder, divisor % remainder];
  const numerator = rate / divisor,
    denominator = pcm.sampleRate / divisor;
  let staged = false;
  // Native SoX uses a phase-adjusted 2x stage before a fractional upsampler.
  if (phase !== 50 && rate > pcm.sampleRate && Math.max(numerator, denominator) >= 5) {
    pcm = rateAudio(
      pcm,
      { rate: pcm.sampleRate * 2, quality, phase, bandwidth, aliasing },
      check,
      charge,
      20 * Math.log10(2),
      memory
    );
    phase = 50;
    staged = true;
    extraRejection = 20 * Math.log10(2);
  }
  const step = pcm.sampleRate / rate;
  if (quality === "q") {
    charge(length * pcm.channels.length * 4);
    return {
      sampleRate: rate,
      channels: pcm.channels.map((channel) =>
        memory.allocate(length * 8, () => Float64Array.from({ length }, (_, i) => {
          if (i % 256 === 0) charge(0);
          const position = i * step,
            at = Math.floor(position),
            t = position - at;
          const a = channel[at - 1] ?? 0,
            b = channel[at] ?? 0,
            c = channel[at + 1] ?? 0,
            d = channel[at + 2] ?? 0;
          // Four-point Lagrange interpolation through positions -1, 0, 1, 2.
          return (
            (-a * t * (t - 1) * (t - 2)) / 6 +
            (b * (t + 1) * (t - 1) * (t - 2)) / 2 -
            (c * (t + 1) * t * (t - 2)) / 2 +
            (d * (t + 1) * t * (t - 1)) / 6
          );
        }))
      )
    };
  }
  // Linear-phase Kaiser-windowed sinc. Quality controls bandwidth and rejection.
  const bits = quality === "v" ? 28 : quality === "h" ? 20 : 16;
  const rejection = bits * 20 * Math.log10(2),
    attenuation = (bits + 1) * 20 * Math.log10(2) + extraRejection;
  let passband =
    quality === "l"
      ? 0.67625
      : 1 - (1 - bandwidth / 100) / ((1.6e-6 * rejection - 7.5e-4) * rejection + 0.646);
  // Native uses a 2x prefilter plus an arbitrary-rate stage in this range,
  // except for small rational conversions that fit a single filter.
  if (phase === 50 && !staged && quality !== "l" && step >= .25 && step <= 1.5
    && Math.max(numerator, denominator) >= 5 && numerator * denominator >= 6) {
    return stagedRate(pcm, rate, length, numerator, bits, passband,
      aliasing ? 2 - bandwidth / 100 : 1, check, charge, memory);
  }
  const phases = phase === 50 ? 1 : Math.min(16, rate / divisor);
  if (staged) passband = 1.5 - (1.5 - 0.074 - passband * 0.426) * (0.00813 * bits + 0.973);
  const scale = staged ? 1 : Math.max(1, step),
    stopband = staged ? 1.5 : aliasing ? 2 - bandwidth / 100 : 1,
    cutoff = (stopband + passband) / (2 * scale * phases);
  const transition = (stopband - passband) / (2 * scale * phases);
  const beta = kaiserBeta(attenuation, transition, cutoff);
  const estimate = ((0.0007528358 - 1.577737e-5 * beta) * beta + 0.6248022) * beta + 0.06186902;
  // SoX's small-rational upsampler rounds taps on the expanded sample lattice.
  // Power-of-two lattices align the half-length to L; others use 1 mod 4 taps.
  const lattice = quality === "l" && step < 1 && numerator < 5 ? numerator : 1;
  const modulo = lattice > 1 && (lattice & (lattice - 1)) === 0 ? 2 * lattice : 4;
  const radius = staged
    ? (Math.floor(estimate / transition) + 1) / 2 - 1 / numerator
    : modulo * Math.floor((Math.ceil(estimate * lattice / transition + 1) + modulo - 2) / modulo) / (2 * lattice);
  const windowRadius = radius + (staged ? 0.75 / numerator : 0.5 / lattice);
  check(Math.ceil(2 * radius + 1), 1);
  if (phase !== 50) {
    charge((2 * radius + 1) * 32);
    const normalization = bessel(beta);
    const filter = memory.allocate((2 * radius + 1) * 8, () => Float64Array.from({ length: 2 * radius + 1 }, (_, i) => {
      const distance = i - radius,
        angle = Math.PI * distance;
      return (
        (phases *
          (angle === 0 ? cutoff : Math.sin(cutoff * angle) / angle) *
          bessel(beta * Math.sqrt(Math.max(0, 1 - (distance / windowRadius) ** 2)))) /
        normalization
      );
    }));
    const { coefficients, peak } = phaseFilter(filter, phase, check, charge, memory);
    // SoX's power-of-two FFT upsampler drops the fractional preload. Other
    // phase counts retain it when inserting zeros, so align directly on peak.
    const offset = (peak + ((phases & (phases - 1)) === 0
      ? (coefficients.length - 1 - peak) % phases : 0)) / phases;
    charge(length * Math.ceil(coefficients.length / phases) * (pcm.channels.length + 4));
    return {
      sampleRate: rate,
      channels: pcm.channels.map((channel) =>
        memory.allocate(length * 8, () => Float64Array.from({ length }, (_, i) => {
          if (i % 256 === 0) charge(0);
          const at = i * step + offset;
          let sum = 0;
          for (
            let j = Math.max(0, Math.ceil(at - (coefficients.length - 1) / phases));
            j <= Math.min(channel.length - 1, Math.floor(at));
            j++
          ) {
            const offset = (at - j) * phases,
              left = Math.floor(offset),
              t = offset - left;
            const a = coefficients[left - 1] ?? 0,
              b = coefficients[left] ?? 0,
              c = coefficients[left + 1] ?? 0,
              d = coefficients[left + 2] ?? 0;
            sum +=
              channel[j]! *
              ((-a * t * (t - 1) * (t - 2)) / 6 +
                (b * (t + 1) * (t - 1) * (t - 2)) / 2 -
                (c * (t + 1) * t * (t - 2)) / 2 +
                (d * (t + 1) * t * (t - 1)) / 6);
          }
          return sum;
        }))
      )
    };
  }
  charge(length * Math.ceil(2 * radius + 1) * (pcm.channels.length + 32));
  const normalization = bessel(beta);
  const output = pcm.channels.map(() => memory.allocate(length * 8, () => new Float64Array(length)));
  for (let i = 0; i < length; i++) {
    if (i % 256 === 0) charge(0);
    const position = i * step;
    for (
      let j = Math.max(0, Math.ceil(position - radius));
      j <= Math.min(pcm.channels[0]!.length - 1, Math.floor(position + radius));
      j++
    ) {
      const distance = j - position,
        angle = Math.PI * distance;
      const coefficient =
        ((angle === 0 ? cutoff : Math.sin(cutoff * angle) / angle) *
          bessel(beta * Math.sqrt(Math.max(0, 1 - (distance / windowRadius) ** 2)))) /
        normalization;
      for (let c = 0; c < output.length; c++)
        output[c]![i] = output[c]![i]! + coefficient * pcm.channels[c]![j]!;
    }
  }
  return { sampleRate: rate, channels: output };
}
