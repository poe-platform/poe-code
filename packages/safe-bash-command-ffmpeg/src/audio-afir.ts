import type { MediaBudgetTracker, MediaTrack } from "@poe-code/mp4-ast";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export function* afirSteps(
  input: MediaTrack, response: MediaTrack, filter: string, budget: MediaBudgetTracker
): Generator<void, MediaTrack> {
  const source = input.decodedAudio, ir = response.decodedAudio;
  if (!source || !ir || source.channels !== ir.channels || source.sampleRate !== ir.sampleRate) {
    throw new Error("afir: inputs must have matching PCM sample rates and channel counts");
  }
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  const options = { irnorm: 1, maxir: 30, minp: 8192, maxp: 8192, precision: 0 };
  const optionBytes = argument.length * 32 + 256;
  let outputBytes = 0, retained = false;
  try {
    budget.allocateMemory(optionBytes);
    for (const part of argument ? argument.split(":") : []) {
      budget.checkCpu(); yield;
      if (!part) continue;
      const equal = part.indexOf("=");
      const key = part.slice(0, equal);
      if (equal < 0 || !Object.hasOwn(options, key)) throw new Error(`afir: unsupported option ${key}`);
      const name = key as keyof typeof options;
      const min = name === "irnorm" ? -1 : name === "maxir" ? 0.1 : name === "precision" ? 0 : name === "minp" ? 1 : 8;
      const max = name === "irnorm" || name === "precision" ? 2 : name === "maxir" ? 60 : 65536;
      const value = yield* parseFilterExpressionSteps(part.slice(equal + 1), "afir", {
        min, max, default: options[name], auto: 0, float: 1, double: 2
      });
      if (!Number.isFinite(value) || value < min || value > max) throw new RangeError(`afir: invalid ${name}`);
      options[name] = name === "maxir" || name === "irnorm" ? Math.fround(value)
        : value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
    }
    // maxir is an AVOption float; native multiplies it by the negotiated stream
    // rate in float precision, then truncates to a coefficient count per channel.
    const maximum = Math.trunc(Math.fround(options.maxir * source.sampleRate));
    const taps = ir.channelData[0]?.length ?? 0;
    let admitted = 0;
    for (const packet of response.samples) {
      budget.checkCpu(); yield;
      const count = Math.max(0, Math.round(packet.duration * ir.sampleRate / response.timescale)
        - (packet.skipSamples ?? 0) - (packet.discardPadding ?? 0));
      const next = Math.min(taps, admitted + count);
      if (next > maximum) throw new Error(`afir: Too big number of coefficients: ${next} > ${maximum}.`);
      admitted = next;
      if (admitted === taps) break;
    }
    // Decoded tracks may omit packet metadata. Admit the remaining samples too.
    if (taps > maximum) throw new Error(`afir: Too big number of coefficients: ${taps} > ${maximum}.`);
    if (!taps) throw new Error("afir: empty impulse response");
    // Borrow decoded coefficients only after admission; no duplicate IR blocks
    // or convolution buffers are retained for an overlong response.
    const double = options.precision === 2 || options.precision === 0 && source.channelData[0] instanceof Float64Array;
    const SampleArray = double ? Float64Array : Float32Array;
    const length = source.channelData[0]?.length ?? 0;
    budget.checkSamples(length);
    budget.checkDuration(length / source.sampleRate);
    outputBytes = length * source.channels * SampleArray.BYTES_PER_ELEMENT;
    budget.allocateMemory(outputBytes);
    const channelData = source.channelData.map(() => new SampleArray(length));
    let gain = 1, work = 0;
    if (options.irnorm >= 0) {
      gain = Infinity;
      for (const channel of ir.channelData) {
        let sum = 0;
        for (const sample of channel) {
          if (work++ % 4096 === 0) { budget.checkCpu(); yield; }
          const value = double ? sample : Math.fround(sample);
          const power = options.irnorm === 0 ? value : Math.abs(value) ** options.irnorm;
          sum = double ? sum + power : Math.fround(sum + Math.fround(power));
        }
        const norm = options.irnorm === 0 ? sum : sum ** (1 / options.irnorm);
        gain = Math.min(gain, double ? 1 / norm : Math.fround(1 / norm));
      }
    }
    for (let channel = 0; channel < source.channels; channel++) {
      const samples = source.channelData[channel]!, coefficients = ir.channelData[channel]!;
      const output = channelData[channel]!;
      for (let frame = 0; frame < length; frame++) {
        let sum = 0;
        for (let tap = 0; tap < Math.min(taps, frame + 1); tap++) {
          if (work++ % 4096 === 0) { budget.checkCpu(); yield; }
          sum = double ? sum + samples[frame - tap]! * (coefficients[tap]! * gain)
            : Math.fround(sum + Math.fround(Math.fround(samples[frame - tap]!) * Math.fround(Math.fround(coefficients[tap]!) * gain)));
        }
        output[frame] = sum;
      }
    }
    retained = true;
    return { ...input,
      codecDescriptions: input.codecDescriptions.map(description => ({ ...description,
        codecName: double ? "pcm_f64le" : "pcm_f32le", bitsPerSample: double ? 64 : 32 })),
      decodedAudio: { ...source, channelData } };
  } finally {
    budget.releaseMemory(optionBytes + (retained ? 0 : outputBytes));
  }
}
