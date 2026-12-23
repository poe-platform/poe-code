import type { PcmAudio } from "@poe-code/audio-ast";
import { convolve } from "./fir.js";
import { bessel, kaiserBeta } from "./kaiser.js";
import { AudioMemory } from "./memory.js";
import { numeric } from "./parameters.js";
import { transform } from "./rate-phase.js";

// ISO 226:2003 frequency, loudness exponent, level correction, hearing threshold.
const contours = [
  [20, .532, -31.6, 78.5], [25, .506, -27.2, 68.7], [31.5, .480, -23, 59.5],
  [40, .455, -19.1, 51.1], [50, .432, -15.9, 44], [63, .409, -13, 37.5],
  [80, .387, -10.3, 31.5], [100, .367, -8.1, 26.5], [125, .349, -6.2, 22.1],
  [160, .330, -4.5, 17.9], [200, .315, -3.1, 14.4], [250, .301, -2, 11.4],
  [315, .288, -1.1, 8.6], [400, .276, -.4, 6.2], [500, .267, 0, 4.4],
  [630, .259, .3, 3], [800, .253, .5, 2.2], [1000, .250, 0, 2.4],
  [1250, .246, -2.7, 3.5], [1600, .244, -4.1, 1.7], [2000, .243, -1, -1.3],
  [2500, .243, 1.7, -4.2], [3150, .243, 2.5, -6], [4000, .242, 1.2, -5.4],
  [5000, .242, -2.1, -1.5], [6300, .245, -7.1, 6], [8000, .254, -11.2, 12.6],
  [10000, .271, -10.7, 13.9], [12500, .301, -3.1, 12.3]
] as const;

export function loudnessAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  const gain = numeric(args[0] ?? "-10", "loudness gain");
  const reference = numeric(args[1] ?? "65", "loudness reference");
  const size = numeric(args[2] ?? "1023", "loudness filter size");
  if (args.length > 3 || gain < -50 || gain > 15 || reference < 50 || reference > 75 || size < 127 || size > 2047)
    throw new Error("Invalid loudness parameters");
  // SoX skips all filter setup for zero gain, including scratch admission.
  if (gain === 0) return pcm;
  const radius = Math.trunc(size), count = 2 * radius + 1;
  const length = 2 ** Math.ceil(Math.log2(Math.max(8192, pcm.sampleRate / 2)));
  const knots = contours.length + 2;
  const samples = pcm.channels[0]!.length * pcm.channels.length;
  check(2 * samples + 2 * length + 4 * knots + count, 1);
  // Admit filter design and convolution together before scratch allocation.
  const convolutionWork = count + samples * count;
  charge(length * Math.log2(length) * 5 + length * 32 + count * 32 + knots * 32 + convolutionWork);
  signal?.throwIfAborted();
  const x = memory.allocate(knots * 8, () => new Float64Array(knots));
  const y = memory.allocate(knots * 8, () => new Float64Array(knots));
  const second = memory.allocate(knots * 8, () => new Float64Array(knots));
  const slopes = memory.allocate(knots * 8, () => new Float64Array(knots));
  const real = memory.allocate(length * 8, () => new Float64Array(length));
  const imaginary = memory.allocate(length * 8, () => new Float64Array(length));
  try {
    y[0] = y[knots - 1] = gain * .2;
    x[knots - 1] = Math.log(100000);
    contours.forEach(([frequency, exponent, correction, threshold], index) => {
      const spl = (phon: number) => 10 / exponent * Math.log10(
        .00447 * (10 ** (.025 * phon) - 1.15) + (.4 * 10 ** ((threshold + correction) / 10 - 9)) ** exponent
      ) - correction + 94;
      x[index + 1] = Math.log(frequency);
      y[index + 1] = spl(reference + gain) - spl(reference);
    });
    // Natural cubic spline in log frequency: solve its tridiagonal system.
    for (let i = 1; i < knots - 1; i++) {
      const span = x[i + 1]! - x[i - 1]!;
      const fraction = (x[i]! - x[i - 1]!) / span;
      const pivot = fraction * second[i - 1]! + 2;
      second[i] = (fraction - 1) / pivot;
      const difference = (y[i + 1]! - y[i]!) / (x[i + 1]! - x[i]!) -
        (y[i]! - y[i - 1]!) / (x[i]! - x[i - 1]!);
      slopes[i] = (6 * difference / span - fraction * slopes[i - 1]!) / pivot;
    }
    for (let i = knots - 2; i >= 0; i--) second[i] = second[i]! * second[i + 1]! + slopes[i]!;
    let lower = 0;
    for (let bin = 0; bin <= length / 2; bin++) {
      if (bin % 256 === 0) { signal?.throwIfAborted(); charge(0); }
      const frequency = pcm.sampleRate * bin / length;
      let db = y[0]!;
      if (frequency >= 1) {
        const position = Math.log(frequency);
        while (lower < knots - 2 && x[lower + 1]! <= position) lower++;
        const upper = lower + 1, span = x[upper]! - x[lower]!;
        const a = (x[upper]! - position) / span, b = 1 - a;
        db = a * y[lower]! + b * y[upper]! +
          ((a ** 3 - a) * second[lower]! + (b ** 3 - b) * second[upper]!) * span ** 2 / 6;
      }
      real[bin] = 10 ** (db / 20);
      if (bin > 0 && bin < length / 2) real[length - bin] = real[bin]!;
    }
    transform(real, imaginary, true);
    signal?.throwIfAborted();
    charge(0);
    const attenuation = 40 + 2 / 3 * Math.abs(gain);
    const beta = attenuation >= 60 ? kaiserBeta(attenuation, .2, 1) : attenuation > 50
      ? .1102 * (attenuation - 8.7) : .58417 * (attenuation - 20.96) ** .4 + .07886 * (attenuation - 20.96);
    const normalization = bessel(beta);
    return convolve(pcm, count, (tap) => {
      const offset = tap - radius;
      return real[(length + offset) % length]! *
        bessel(beta * Math.sqrt(1 - (offset / radius) ** 2)) / normalization;
    }, check, (work) => {
      // Convolution was admitted above; retain its cancellation/deadline polls.
      if (work === 0) charge(0);
    }, signal, memory);
  } finally {
    memory.free([x, y, second, slopes, real, imaginary]);
  }
}
