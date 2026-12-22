import type { MediaBudgetTracker, MediaTrack } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function affineProjectionAudio(
  first: MediaTrack, desired: MediaTrack, filter: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaTrack> {
  const defaults = { order: 16, projection: 2, mu: Math.fround(0.0001), delta: Math.fround(0.001), out_mode: 2, precision: 0 };
  const options = { ...defaults };
  const bounds = { order: [1, 32767], projection: [1, 256], mu: [0, 1], delta: [0, 1], out_mode: [0, 4], precision: [0, 2] };
  const names = Object.keys(options) as (keyof typeof options)[];
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  const fields = argument ? argument.split(":") : [];
  for (const [index, option] of fields.entries()) {
    if (!option && index === fields.length - 1) continue;
    const separator = option.indexOf("=");
    const key = separator < 0 ? names[index] : option.slice(0, separator).trim() as keyof typeof options;
    const text = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (!key || !Object.hasOwn(options, key)) throw new Error(`aap: unsupported option ${key}`);
    const choices = key === "out_mode" ? ["i", "d", "o", "n", "e"] : key === "precision" ? ["auto", "float", "double"] : [];
    const [min, max] = bounds[key];
    let value = parseFilterExpression(text, "aap", {
      min: min!, max: max!, default: defaults[key],
      ...Object.fromEntries(choices.map((choice, i) => [choice, i]))
    });
    if (!text || !Number.isFinite(value) || value < min! || value > max!) throw new Error(`aap: invalid ${key}`);
    if (key === "mu" || key === "delta") value = Math.fround(value);
    else {
      const floor = Math.floor(value);
      value = value - floor === 0.5 ? floor + floor % 2 : Math.round(value);
    }
    options[key] = value;
  }
  if (options.projection !== 2) throw new Error("aap: only projection=2 is supported");
  const a = first.decodedAudio, b = desired.decodedAudio;
  if (!a || !b) throw new Error("aap requires decoded PCM audio");
  if (a.sampleRate !== b.sampleRate || a.channels !== b.channels || a.channelMask !== b.channelMask) {
    throw new Error("aap requires matching sample rates and channel layouts");
  }
  signal?.throwIfAborted(); budget.checkCpu();
  const length = Math.min(a.channelData[0]!.length, b.channelData[0]!.length);
  budget.checkSamples(length);
  budget.checkDuration(length / a.sampleRate);
  const double = options.precision === 2 || (options.precision === 0 && a.channelData[0] instanceof Float64Array);
  const ArrayType = double ? Float64Array : Float32Array;
  const round = double ? (value: number) => value : Math.fround;
  const { order, mu, delta, out_mode: mode } = options;
  // One extra history sample supplies the previous projection row. Channels
  // reuse the same zeroed scratch; only their output remains allocated.
  const scratchBytes = (2 * order + 1 + 4) * ArrayType.BYTES_PER_ELEMENT;
  let outputBytes = 0;
  try {
    budget.allocateMemory(scratchBytes);
    const history = new ArrayType(order + 1);
    const coefficients = new ArrayType(order);
    const matrix = new ArrayType(4);
    outputBytes = length * a.channels * ArrayType.BYTES_PER_ELEMENT;
    budget.allocateMemory(outputBytes);
    const channelData = a.channelData.map(() => new ArrayType(length));
    let work = 0;
    for (let channel = 0; channel < a.channels; channel++) {
      history.fill(0); coefficients.fill(0);
      let offset = 0, previousError = 0, row = 0;
      for (let sample = 0; sample < length; sample++) {
        if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const input = round(a.channelData[channel]![sample]!);
        const target = round(b.channelData[channel]![sample]!);
        history[offset] = input;
        let prediction = 0;
        matrix.fill(0);
        for (let tap = 0; tap < order; tap++) {
          if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const x = history[(offset + tap) % history.length]!;
          const y = history[(offset + tap + 1) % history.length]!;
          prediction = round(prediction + round(coefficients[tap]! * x));
          matrix[0] = round(matrix[0]! + round(x * x));
          matrix[1] = round(matrix[1]! + round(x * y));
          matrix[3] = round(matrix[3]! + round(y * y));
        }
        const error = round(target - prediction);
        channelData[channel]![sample] = mode === 0 ? input : mode === 1 ? target
          : mode === 2 ? error : mode === 3 ? round(input - prediction) : prediction;
        if (mu !== 0) {
          matrix[0] = round(matrix[0]! + delta);
          matrix[3] = round(matrix[3]! + delta);
          matrix[2] = matrix[1]!;
          // Match FFmpeg's pivoted LU inversion, including float rounding and
          // row pointers retained between samples; a determinant-based solve
          // changes the response for short, strongly correlated histories.
          let pivot = false;
          if (Math.abs(matrix[2 - row]!) > Math.abs(matrix[row]!)) {
            row = 2 - row;
            pivot = true;
          }
          const upper = matrix[row]!, right = matrix[row + 1]!;
          const lower = round(matrix[2 - row]! / upper);
          const diagonal = round(matrix[3 - row]! - round(lower * right));
          if (upper === 0 || diagonal === 0) throw new Error("aap: singular projection matrix; use a positive delta");
          const inverse10 = round((pivot ? 1 : -lower) / diagonal);
          const inverse11 = round((pivot ? -lower : 1) / diagonal);
          const inverse00 = round(round((pivot ? 0 : 1) - round(right * inverse10)) / upper);
          const inverse01 = round(round((pivot ? 1 : 0) - round(right * inverse11)) / upper);
          const w0 = round(round(inverse00 * error) + round(inverse01 * previousError));
          const w1 = round(round(inverse10 * error) + round(inverse11 * previousError));
          for (let tap = 0; tap < order; tap++) {
            if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const correction = round(round(history[(offset + tap) % history.length]! * w0)
              + round(history[(offset + tap + 1) % history.length]! * w1));
            coefficients[tap] = round(coefficients[tap]! + round(mu * correction));
          }
        }
        previousError = error;
        offset = offset === 0 ? order : offset - 1;
      }
    }
    const samples: MediaTrack["samples"][number][] = [];
    let start = 0;
    for (const packet of first.samples) {
      if (start >= length) break;
      if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const duration = Math.min(length - start, Math.max(0, Math.round(packet.duration * a.sampleRate / first.timescale)
        - (packet.skipSamples ?? 0) - (packet.discardPadding ?? 0)));
      const pts = Math.round(packet.pts * a.sampleRate / first.timescale) + (packet.skipSamples ?? 0);
      outputBytes += 96;
      budget.allocateMemory(96);
      samples.push({ data: new Uint8Array(0), size: 0, pts, dts: pts, cts: 0,
        duration, isKeyframe: true, sampleDescriptionIndex: 1 });
      start += duration;
    }
    outputBytes = 0;
    return { ...first, timescale: a.sampleRate, duration: length, samples, editList: undefined,
      decodedAudio: { ...a, channelData } };
  } finally { budget.releaseMemory(scratchBytes + outputBytes); }
}
