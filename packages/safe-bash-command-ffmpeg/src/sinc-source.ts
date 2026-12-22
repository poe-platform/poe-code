import type { MediaBudgetTracker, MediaDocument, MediaTrack } from "@poe-code/mp4-ast";
import { parseFilterExpressionSteps } from "./filter-expression.js";

function besselI0(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; k < 256; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
    if (term <= sum * Number.EPSILON) break;
  }
  return sum;
}

// Attenuation/transition-width fit used by FFmpeg's Kaiser-window design.
function kaiserBeta(attenuation: number, transition: number): number {
  if (attenuation < 60) return attenuation > 50 ? 0.1102 * (attenuation - 8.7)
    : 0.58417 * (attenuation - 20.96) ** 0.4 + 0.07886 * (attenuation - 20.96);
  const coefficients = [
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
  const realm = Math.log2(transition / 0.0005);
  const values = [Math.trunc(realm), Math.trunc(realm) + 1].map(index => {
    const c = coefficients[Math.max(0, Math.min(coefficients.length - 1, index))]!;
    return ((c[0]! * attenuation + c[1]!) * attenuation + c[2]!) * attenuation + c[3]!;
  });
  return values[0]! + (values[1]! - values[0]!) * (realm - Math.trunc(realm));
}

export function* sincSourceSteps(argument: string, budget: MediaBudgetTracker, durationOverride?: number, maxFrames?: number): Generator<void, MediaDocument> {
  const values: Record<string, number> = { sample_rate: 44100, nb_samples: 1024, hp: 0, lp: 0, phase: 50, beta: -1, att: 120, round: 0, hptaps: 0, lptaps: 0 };
  const aliases: Record<string, string> = { r: "sample_rate", n: "nb_samples" };
  const bounds: Record<string, [number, number]> = { sample_rate: [1, 2147483647], nb_samples: [1, 2147483647],
    hp: [0, 2147483647], lp: [0, 2147483647], phase: [0, 100], beta: [-1, 256], att: [40, 180], round: [0, 1], hptaps: [0, 32768], lptaps: [0, 32768] };
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const option = separator < 0 ? Object.keys(values)[position++]! : part.slice(0, separator).trim();
    const key = aliases[option] ?? option;
    if (!Object.hasOwn(values, key)) throw new Error(`sinc: unknown option ${option}`);
    const [min, max] = bounds[key]!;
    const value = yield* parseFilterExpressionSteps(separator < 0 ? part : part.slice(separator + 1), "sinc", { min, max, default: values[key]! });
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`sinc: invalid ${key}`);
    values[key] = ["sample_rate", "nb_samples", "round", "hptaps", "lptaps"].includes(key) ? Math.round(value) : Math.fround(value);
    budget.checkCpu();
    yield;
  }
  if (values.phase !== 50) throw new Error("sinc: only linear phase (phase=50) is supported");
  const sampleRate = values.sample_rate!, frameSize = values.nb_samples!;
  if (values.hp! >= sampleRate / 2 || values.lp! >= sampleRate / 2) throw new Error("sinc: filter frequency must be below half the sample rate");
  if (!values.hp && !values.lp) throw new Error("sinc: hp or lp must be positive");
  if (values.hp && values.lp) throw new Error("sinc: combined high-pass and low-pass filters are unsupported");
  const cutoff = (values.hp || values.lp)! * 2 / sampleRate;
  const beta = values.beta! < 0 ? kaiserBeta(values.att!, 0.0125 / cutoff) : values.beta!;
  let taps = (values.hp ? values.hptaps : values.lptaps)!;
  if (!taps) {
    const width = values.att! < 60 ? (values.att! - 7.95) / (2.285 * Math.PI * 2)
      : ((0.0007528358 - 1.577737e-5 * beta) * beta + 0.6248022) * beta + 0.06186902;
    taps = Math.max(11, Math.min(32767, Math.ceil(width / 0.025 + 1)));
    if (values.round) taps = 1 + 2 * Math.trunc(Math.trunc(Math.trunc(taps / 2) * cutoff + 0.5) / cutoff + 0.5);
  }
  taps |= 1;
  const paddedSamples = 2 ** (Math.floor(Math.log2(taps)) + 1);
  const totalSamples = Math.min(paddedSamples, maxFrames === undefined ? paddedSamples : maxFrames * frameSize,
    durationOverride === undefined ? paddedSamples : Math.max(0, Math.round(durationOverride * sampleRate)));
  budget.checkDuration(totalSamples / sampleRate);
  budget.checkSamples(Math.ceil(totalSamples / frameSize));
  budget.checkStreams(1);
  budget.checkCpu();
  const outputBytes = totalSamples * 8 + Math.ceil(totalSamples / frameSize) * 96;
  let retained = false;
  try {
    budget.allocateMemory(outputBytes);
    const channel = new Float32Array(totalSamples);
    const normalization = besselI0(beta);
    const center = (taps - 1) / 2;
    for (let i = 0; i <= center && i < totalSamples; i++) {
      if (i % 128 === 0) { budget.checkCpu(); yield; }
      const z = i - center, x = z * Math.PI;
      const window = besselI0(beta * Math.sqrt(Math.max(0, 1 - (center ? z / center : 0) ** 2))) / normalization;
      const lowpass = Math.fround((x ? Math.sin(cutoff * x) / x : cutoff) * window);
      const value = values.hp ? Math.fround((i === center ? 1 : 0) - lowpass) : lowpass;
      if (i < totalSamples) channel[i] = value;
      if (taps - 1 - i < totalSamples) channel[taps - 1 - i] = value;
    }
    const samples: MediaTrack["samples"][number][] = [];
    for (let start = 0; start < totalSamples; start += frameSize) {
      budget.checkCpu();
      yield;
      const count = Math.min(frameSize, totalSamples - start);
      const data = new Uint8Array(count * 4);
      const packet = new DataView(data.buffer);
      for (let i = 0; i < count; i++) {
        if (i % 1024 === 0) { budget.checkCpu(); yield; }
        const index = start + i;
        packet.setFloat32(i * 4, channel[index]!, true);
      }
      samples.push({ data, size: data.length, pts: start, dts: start, cts: 0,
        duration: count, isKeyframe: true, sampleDescriptionIndex: 1 });
    }
    retained = true;
    return {
      containerFormat: "lavfi", timescale: sampleRate, duration: totalSamples,
      durationSeconds: totalSamples / sampleRate, metadata: {},
      tracks: [{ id: 1, type: "audio", handlerType: "soun", language: "und", enabled: true,
        timescale: sampleRate, duration: totalSamples, samples,
        codecDescriptions: [{ formatFourCC: "fl32", codecName: "pcm_f32le", sampleRate,
          channels: 1, channelLayout: "mono", bitsPerSample: 32 }],
        decodedAudio: { sampleRate, channels: 1, channelData: [channel], channelMask: 4 } }]
    };
  } finally {
    if (!retained) budget.releaseMemory(outputBytes);
  }
}
