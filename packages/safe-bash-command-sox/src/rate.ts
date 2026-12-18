import type { PcmAudio } from "@poe-code/audio-ast";
import { frequency, numeric } from "./parameters.js";
import { phaseFilter } from "./rate-phase.js";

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

function bessel(x: number): number {
  let sum = 1,
    term = 1;
  for (let k = 1; k < 32; k++) {
    term *= (x * x) / (4 * k * k);
    sum += term;
    if (term < sum * Number.EPSILON) break;
  }
  return sum;
}

export function rateAudio(
  pcm: PcmAudio,
  { rate, quality = "h", phase = 50, bandwidth = 95, aliasing = false }: RateOptions,
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  extraRejection = 0
): PcmAudio {
  if (!Number.isInteger(rate) || rate < 1 || rate > 0xffffffff)
    throw new Error("Invalid sample rate");
  const length = Math.round((pcm.channels[0]!.length * rate) / pcm.sampleRate);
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
      20 * Math.log10(2)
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
        Float64Array.from({ length }, (_, i) => {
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
        })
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
  const phases = phase === 50 ? 1 : Math.min(16, rate / divisor);
  if (staged) passband = 1.5 - (1.5 - 0.074 - passband * 0.426) * (0.00813 * bits + 0.973);
  const scale = staged ? 1 : Math.max(1, step),
    stopband = staged ? 1.5 : aliasing ? 2 - bandwidth / 100 : 1,
    cutoff = (stopband + passband) / (2 * scale * phases);
  // SoX's high-rejection Kaiser fit, indexed by transition-width octaves.
  const fits = [
    [-6.784957e-10, 1.02856e-5, 0.1087556, -0.8978365],
    [-6.897885e-10, 1.027433e-5, 0.10876, -0.8974658],
    [-1.000683e-9, 1.030092e-5, 0.1087677, -0.8977898],
    [-3.654474e-10, 1.040631e-5, 0.1087085, -0.8917766],
    [8.106988e-9, 6.983091e-6, 0.1091387, -0.9022048],
    [9.519571e-9, 7.272678e-6, 0.1090068, -0.8890768],
    [-5.626821e-9, 1.342186e-5, 0.1083999, -0.8565452],
    [-9.965946e-8, 5.073548e-5, 0.1040967, -0.6822778],
    [1.604808e-7, -5.856462e-5, 0.1185998, -1.24824],
    [-1.511964e-7, 6.363034e-5, 0.1064627, -0.8076665]
  ];
  const transition = (stopband - passband) / (2 * scale * phases);
  const octave = Math.log2((transition * 0.5) / cutoff / 0.0005);
  const at = Math.trunc(octave);
  const fitted = (index: number) => {
    const c = fits[Math.max(0, Math.min(fits.length - 1, index))]!;
    return ((c[0]! * attenuation + c[1]!) * attenuation + c[2]!) * attenuation + c[3]!;
  };
  const beta = fitted(at) + (fitted(at + 1) - fitted(at)) * (octave - at);
  const estimate = ((0.0007528358 - 1.577737e-5 * beta) * beta + 0.6248022) * beta + 0.06186902;
  const radius = staged
    ? (Math.floor(estimate / transition) + 1) / 2 - 1 / numerator
    : 2 * Math.floor((Math.ceil(estimate / transition + 1) + 2) / 4);
  const windowRadius = radius + (staged ? 0.75 / numerator : 0.5);
  check(Math.ceil(2 * radius + 1), 1);
  if (phase !== 50) {
    charge((2 * radius + 1) * 32);
    const normalization = bessel(beta);
    const filter = Float64Array.from({ length: 2 * radius + 1 }, (_, i) => {
      const distance = i - radius,
        angle = Math.PI * distance;
      return (
        (phases *
          (angle === 0 ? cutoff : Math.sin(cutoff * angle) / angle) *
          bessel(beta * Math.sqrt(Math.max(0, 1 - (distance / windowRadius) ** 2)))) /
        normalization
      );
    });
    const { coefficients, peak } = phaseFilter(filter, phase, check, charge);
    charge(length * Math.ceil(coefficients.length / phases) * (pcm.channels.length + 4));
    return {
      sampleRate: rate,
      channels: pcm.channels.map((channel) =>
        Float64Array.from({ length }, (_, i) => {
          const at = i * step + (peak + ((coefficients.length - 1 - peak) % phases)) / phases;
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
        })
      )
    };
  }
  charge(length * Math.ceil(2 * radius + 1) * (pcm.channels.length + 32));
  const normalization = bessel(beta);
  const output = pcm.channels.map(() => new Float64Array(length));
  for (let i = 0; i < length; i++) {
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
