import type { MediaBudgetTracker, MediaDocument, MediaTrack } from "@poe-code/mp4-ast";
import { md5 } from "safe-bash-checksum-engine/md5";
import { parseHlsDuration } from "safe-bash-command-ffprobe/media";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export function* noiseSourceSteps(argument: string, budget: MediaBudgetTracker, durationOverride?: number, maxFrames?: number): Generator<void, MediaDocument> {
  const values: Record<string, number> = { sample_rate: 48000, amplitude: 1, duration: 0, color: 0, seed: -1, nb_samples: 1024, density: 0.05 };
  const aliases: Record<string, string> = { r: "sample_rate", a: "amplitude", d: "duration", c: "color", colour: "color", s: "seed", n: "nb_samples" };
  const bounds: Record<string, [number, number]> = { sample_rate: [15, 2147483647], amplitude: [0, 1], duration: [0, Number.MAX_SAFE_INTEGER / 1e6],
    color: [0, 5], seed: [-1, 0xffffffff], nb_samples: [1, 2147483647], density: [0, 1] };
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const option = separator < 0 ? Object.keys(values)[position++]! : part.slice(0, separator).trim();
    const key = aliases[option] ?? option;
    if (!Object.hasOwn(values, key)) throw new Error(`anoisesrc: unknown option ${option}`);
    const text = separator < 0 ? part : part.slice(separator + 1);
    const [min, max] = bounds[key]!;
    const value = key === "duration" ? parseHlsDuration(text) : yield* parseFilterExpressionSteps(text, "anoisesrc", {
      min, max, default: values[key]!, ...(key === "color" ? { white: 0, pink: 1, brown: 2, blue: 3, violet: 4, velvet: 5 } : {})
    });
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`anoisesrc: invalid ${key}`);
    values[key] = ["sample_rate", "color", "seed", "nb_samples"].includes(key) ? Math.round(value) : value;
    budget.checkCpu();
    yield;
  }
  const sampleRate = values.sample_rate!, amplitude = values.amplitude!, color = values.color!;
  const frameSize = values.nb_samples!, density = values.density!;
  // Like the other lavfi sources, an otherwise unbounded source defaults to one second.
  const duration = Math.min(values.duration || Infinity, durationOverride ?? (values.duration || 1));
  const totalSamples = Math.min(Math.round(Math.round(duration * 1e6) * sampleRate / 1e6),
    maxFrames !== undefined && maxFrames >= 0 ? maxFrames * frameSize : Infinity);
  if (!Number.isSafeInteger(totalSamples) || totalSamples < 0) throw new Error("anoisesrc: invalid duration");
  budget.checkDuration(totalSamples / sampleRate);
  budget.checkSamples(Math.ceil(totalSamples / frameSize));
  budget.checkStreams(1);
  budget.checkCpu();

  // Retain decoded doubles and packet bytes; account for each packet header too.
  const outputBytes = totalSamples * 16 + Math.ceil(totalSamples / frameSize) * 96;
  const scratchBytes = 64 * 4 + 7 * 8 + 32;
  let retained = false;
  try {
    budget.allocateMemory(outputBytes + scratchBytes);
    const channel = new Float64Array(totalSamples);
    const state = new Uint32Array(64);
    const history = new Float64Array(7);
    let digest: Uint8Array = new Uint8Array(16);
    const seed = values.seed === -1 ? Math.floor(Math.random() * 0x100000000) : values.seed!;
    // Expand the seed for FFmpeg's additive lagged Fibonacci generator.
    for (let i = 8; i < 64; i += 4) {
      new DataView(digest.buffer, digest.byteOffset, 16).setUint32(0, seed, true);
      digest[4] = i;
      digest = md5(digest);
      const view = new DataView(digest.buffer, digest.byteOffset, 16);
      for (let j = 0; j < 4; j++) state[i + j] = view.getUint32(j * 4, true);
    }
    const samples: MediaTrack["samples"][number][] = [];
    for (let start = 0; start < totalSamples; start += frameSize) {
      budget.checkCpu();
      yield;
      const count = Math.min(frameSize, totalSamples - start);
      const data = new Uint8Array(count * 8);
      const packet = new DataView(data.buffer);
      for (let offset = 0; offset < count; offset++) {
        if (offset % 1024 === 0) { budget.checkCpu(); yield; }
        const i = start + offset;
        const random = (state[(i - 24) & 63]! + state[(i - 55) & 63]!) >>> 0;
        state[i & 63] = random;
        const white = amplitude * (2 * (random / 0xffffffff) - 1);
        let value = white;
        if (color === 1 || color === 3) {
          const direction = color === 1 ? 1 : -1;
          history[0] = direction * 0.99886 * history[0]! + white * 0.0555179;
          history[1] = direction * 0.99332 * history[1]! + white * 0.0750759;
          history[2] = direction * 0.96900 * history[2]! + white * 0.1538520;
          history[3] = direction * 0.86650 * history[3]! + white * 0.3104856;
          history[4] = direction * 0.55000 * history[4]! + white * 0.5329522;
          history[5] = -direction * 0.7616 * history[5]! - white * 0.0168980;
          value = (history[0]! + history[1]! + history[2]! + history[3]! + history[4]! + history[5]! + history[6]! + white * 0.5362) * 0.11;
          history[6] = white * 0.115926;
        } else if (color === 2 || color === 4) {
          history[0] = (0.02 * white + (color === 2 ? history[0]! : -history[0]!)) / 1.02;
          value = history[0]! * 3.5;
        } else if (color === 5) {
          value = Math.sign(white) * amplitude * Number(Math.abs(white) < amplitude * density);
        }
        channel[i] = value;
        packet.setFloat64(offset * 8, value, true);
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
        codecDescriptions: [{ formatFourCC: "fl64", codecName: "pcm_f64le", sampleRate,
          channels: 1, channelLayout: "mono", bitsPerSample: 64 }],
        decodedAudio: { sampleRate, channels: 1, channelData: [channel], channelMask: 4 } }]
    };
  } finally {
    budget.releaseMemory(scratchBytes + (retained ? 0 : outputBytes));
  }
}
