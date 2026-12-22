import type { MediaBudgetTracker, MediaDocument, MediaTrack } from "@poe-code/mp4-ast";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export function* hilbertSourceSteps(argument: string, budget: MediaBudgetTracker, durationOverride?: number): Generator<void, MediaDocument> {
  const options: Record<string, string> = { sample_rate: "44100", taps: "22051", nb_samples: "1024", win_func: "blackman" };
  const aliases: Record<string, string> = { r: "sample_rate", t: "taps", n: "nb_samples", w: "win_func" };
  const optionBytes = argument.length * 32 + 256;
  let outputBytes = 0;
  let retained = false;
  try {
    budget.allocateMemory(optionBytes);
    let position = 0;
    for (const part of argument.split(":")) {
      if (!part) continue;
      const separator = part.indexOf("=");
      const option = separator < 0 ? Object.keys(options)[position++]! : part.slice(0, separator).trim();
      const key = aliases[option] ?? option;
      if (!Object.hasOwn(options, key)) throw new Error(`hilbert: unknown option ${option}`);
      options[key] = separator < 0 ? part : part.slice(separator + 1);
      budget.checkCpu();
      yield;
    }
    const values: number[] = [];
    for (const [key, min, max] of [["sample_rate", 1, 2147483647], ["taps", 11, 65535], ["nb_samples", 1, 2147483647]] as const) {
      const value = yield* parseFilterExpressionSteps(options[key]!, "hilbert", {});
      if (!Number.isFinite(value) || value < min || value > max) throw new Error(`hilbert: invalid ${key}`);
      values.push(Math.round(value));
    }
    const [sampleRate, taps, frameSize] = values as [number, number, number];
    if (!(taps & 1)) throw new Error("hilbert: number of taps must be odd");
    const windows = ["rect", "hann", "hamming", "blackman"];
    const window = options.win_func === "hanning" ? "hann" : windows[Number(options.win_func)] ?? options.win_func;
    if (!windows.includes(window!)) throw new Error(`hilbert: unsupported window ${options.win_func}`);
    const totalSamples = Math.min(taps, Math.max(0, Math.round((durationOverride ?? taps / sampleRate) * sampleRate)));
    budget.checkDuration(totalSamples / sampleRate);
    budget.checkSamples(Math.ceil(totalSamples / frameSize));
    budget.checkStreams(1);
    budget.checkCpu();
    // Reserve coefficients, packet payloads and packet metadata before constructing them.
    // Evaluate the window in place, avoiding a second tap-sized buffer.
    outputBytes = totalSamples * 8 + Math.ceil(totalSamples / frameSize) * 96;
    budget.allocateMemory(outputBytes);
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
        const k = i - middle;
        if (k & 1) {
          const angle = 2 * Math.PI * i / (taps - 1);
          const weight = Math.fround(window === "rect" ? 1 : window === "hamming" ? 0.54 - 0.46 * Math.cos(angle)
            : window === "blackman" ? 0.42659 - 0.49656 * Math.cos(angle) + 0.076849 * Math.cos(2 * angle)
              : 0.5 * (1 - Math.cos(angle)));
          // Native Hilbert uses float intermediates for pi*k, cosf, division and multiplication.
          const pk = Math.fround(Math.PI * k);
          coefficients[i] = weight * Math.fround(Math.fround(1 - Math.fround(Math.cos(pk))) / pk);
        }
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
    budget.releaseMemory(optionBytes + (retained ? 0 : outputBytes));
  }
}
