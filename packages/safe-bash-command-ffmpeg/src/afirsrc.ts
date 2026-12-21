import type { MediaBudgetTracker, MediaDocument, MediaTrack } from "@poe-code/mp4-ast";
import { transform } from "./audio-fft.js";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export function* firSourceSteps(argument: string, budget: MediaBudgetTracker, durationOverride?: number): Generator<void, MediaDocument> {
  const options: Record<string, string> = { taps: "1025", frequency: "0 1", magnitude: "1 1", phase: "0 0", sample_rate: "44100", nb_samples: "1024", win_func: "blackman" };
  const aliases: Record<string, string> = { t: "taps", f: "frequency", m: "magnitude", p: "phase", r: "sample_rate", n: "nb_samples", w: "win_func" };
  // Bound the temporary strings and numeric breakpoint arrays before parsing.
  const optionBytes = argument.length * 32 + 256;
  let outputBytes = 0;
  let scratchBytes = 0;
  let retained = false;
  try {
    budget.allocateMemory(optionBytes);
    let position = 0;
    for (const part of argument.split(":")) {
      if (!part) continue;
      const separator = part.indexOf("=");
      const option = separator < 0 ? Object.keys(options)[position++]! : part.slice(0, separator).trim();
      const key = aliases[option] ?? option;
      if (!Object.hasOwn(options, key)) throw new Error(`afirsrc: unknown option ${option}`);
      options[key] = separator < 0 ? part : part.slice(separator + 1);
      budget.checkCpu();
      yield;
    }
    const values: number[] = [];
    for (const [key, min, max] of [["taps", 9, 65535], ["sample_rate", 1, 2147483647], ["nb_samples", 1, 2147483647]] as const) {
      const value = Math.round(yield* parseFilterExpressionSteps(options[key]!, "afirsrc", {}));
      if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`afirsrc: invalid ${key}`);
      values.push(value);
    }
    const taps = values[0]! | 1;
    const sampleRate = values[1]!;
    const frameSize = values[2]!;
    const points: number[][] = [];
    for (const key of ["frequency", "magnitude", "phase"]) {
      const list: number[] = [];
      for (const token of options[key]!.trim().split(/\s+/)) {
        const value = Math.fround(Number(token));
        if (!token || !Number.isFinite(value)) throw new Error(`afirsrc: invalid ${key}`);
        list.push(value);
        if (list.length % 1024 === 0) { budget.checkCpu(); yield; }
      }
      points.push(list);
    }
    const [frequency, magnitude, phase] = points as [number[], number[], number[]];
    if (frequency.length < 2 || frequency.length !== magnitude.length || frequency.length !== phase.length) {
      throw new Error("afirsrc: frequency, magnitude and phase must have the same length, at least two");
    }
    for (let i = 0; i < frequency.length; i++) {
      if ((i === 0 && frequency[i] !== 0) || (i === frequency.length - 1 && frequency[i] !== 1)
        || (i > 0 && frequency[i]! < frequency[i - 1]!)) throw new Error("afirsrc: frequencies must increase from 0 to 1");
      if (i % 1024 === 0) { budget.checkCpu(); yield; }
    }
    const windows = ["rect", "hann", "hamming", "blackman"];
    const window = options.win_func === "hanning" ? "hann" : windows[Number(options.win_func)] ?? options.win_func;
    if (!windows.includes(window!)) throw new Error(`afirsrc: unsupported window ${options.win_func}`);
    const totalSamples = Math.min(taps, Math.max(0, Math.round((durationOverride ?? taps / sampleRate) * sampleRate)));
    budget.checkDuration(totalSamples / sampleRate);
    budget.checkSamples(Math.ceil(totalSamples / frameSize));
    budget.checkStreams(1);
    // The tap limit bounds the FFT to 65536 points (524288 butterflies).
    const fftSize = 2 ** (Math.floor(Math.log2(taps)) + 1);
    outputBytes = totalSamples * 8 + Math.ceil(totalSamples / frameSize) * 96;
    budget.allocateMemory(outputBytes);
    scratchBytes = fftSize * 8;
    budget.allocateMemory(scratchBytes);
    const real = new Float32Array(fftSize);
    const imaginary = new Float32Array(fftSize);
    let segment = 1;
    for (let i = 0; i < fftSize / 2; i++) {
      if (i % 1024 === 0) { budget.checkCpu(); yield; }
      const x = i / (fftSize / 2);
      while (segment < frequency.length - 1 && x > frequency[segment]!) {
        segment++;
        if (segment % 1024 === 0) { budget.checkCpu(); yield; }
      }
      const ratio = Math.fround(Math.fround(x - frequency[segment - 1]!) / Math.fround(frequency[segment]! - frequency[segment - 1]!));
      const mg = Math.fround(Math.fround(ratio * Math.fround(magnitude[segment]! - magnitude[segment - 1]!)) + magnitude[segment - 1]!);
      const ph = Math.fround(Math.fround(ratio * Math.fround(phase[segment]! - phase[segment - 1]!)) + phase[segment - 1]!);
      real[i] = mg * Math.fround(Math.cos(ph));
      imaginary[i] = mg * Math.fround(Math.sin(ph));
    }
    budget.checkCpu();
    yield;
    transform(real, imaginary, true);
    budget.checkCpu();
    yield;
    const coefficients = new Float32Array(totalSamples);
    const samples: MediaTrack["samples"][number][] = [];
    const middle = taps >> 1;
    for (let start = 0; start < totalSamples; start += frameSize) {
      budget.checkCpu();
      yield;
      const count = Math.min(frameSize, totalSamples - start);
      const data = new Uint8Array(count * 4);
      const packet = new DataView(data.buffer);
      for (let offset = 0; offset < count; offset++) {
        if (offset % 1024 === 0) { budget.checkCpu(); yield; }
        const i = start + offset;
        const angle = 2 * Math.PI * i / (taps - 1);
        const weight = Math.fround(window === "rect" ? 1 : window === "hamming" ? 0.54 - 0.46 * Math.cos(angle)
          : window === "blackman" ? 0.42659 - 0.49656 * Math.cos(angle) + 0.076849 * Math.cos(2 * angle)
            : 0.5 * (1 - Math.cos(angle)));
        coefficients[i] = Math.fround(real[Math.abs(middle - i)]! * (2 / fftSize)) * weight;
        packet.setFloat32(offset * 4, coefficients[i]!, true);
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
        decodedAudio: { sampleRate, channels: 1, channelData: [coefficients], channelMask: 4 } }]
    };
  } finally {
    budget.releaseMemory(optionBytes + scratchBytes + (retained ? 0 : outputBytes));
  }
}
