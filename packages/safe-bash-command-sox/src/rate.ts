import type { PcmAudio } from "@poe-code/audio-ast";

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
  rate: number,
  quality: string,
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void
): PcmAudio {
  if (!Number.isInteger(rate) || rate < 1 || rate > 0xffffffff)
    throw new Error("Invalid sample rate");
  const length = Math.round((pcm.channels[0]!.length * rate) / pcm.sampleRate);
  check(length);
  if (rate === pcm.sampleRate) return pcm;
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
    attenuation = (bits + 1) * 20 * Math.log10(2);
  const passband =
    quality === "l" ? 0.67625 : 1 - 0.05 / ((1.6e-6 * rejection - 7.5e-4) * rejection + 0.646);
  const scale = Math.max(1, step),
    cutoff = (1 + passband) / (2 * scale);
  const beta = 0.1102 * (attenuation - 8.7);
  const radius = Math.ceil(((attenuation - 8) * scale) / (2.285 * 2 * Math.PI * (1 - passband)));
  check(2 * radius + 1, 1);
  charge(length * (2 * radius + 1) * (pcm.channels.length + 32));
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
          bessel(beta * Math.sqrt(Math.max(0, 1 - (distance / radius) ** 2)))) /
        normalization;
      for (let c = 0; c < output.length; c++)
        output[c]![i] = output[c]![i]! + coefficient * pcm.channels[c]![j]!;
    }
  }
  return { sampleRate: rate, channels: output };
}
