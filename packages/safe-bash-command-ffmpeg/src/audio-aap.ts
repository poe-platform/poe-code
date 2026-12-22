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
  if (options.projection !== 2 && options.projection !== 3) throw new Error("aap: only projection=2 or 3 is supported");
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
  const { order, projection, mu, delta, out_mode: mode } = options;
  // Delayed rows share one history buffer. Channels reuse scratch; only
  // output remains allocated. The row map preserves native LUP pivot order.
  const scratchBytes = (2 * order + projection - 1 + 2 * projection * projection + 2 * projection)
    * ArrayType.BYTES_PER_ELEMENT + 2 * projection * Int32Array.BYTES_PER_ELEMENT;
  let outputBytes = 0;
  try {
    budget.allocateMemory(scratchBytes);
    const history = new ArrayType(order + projection - 1);
    const coefficients = new ArrayType(order);
    const matrix = new ArrayType(projection * projection);
    const inverse = new ArrayType(projection * projection);
    const errors = new ArrayType(projection);
    const weights = new ArrayType(projection);
    const rows = new Int32Array(projection);
    const permutation = new Int32Array(projection);
    outputBytes = length * a.channels * ArrayType.BYTES_PER_ELEMENT;
    budget.allocateMemory(outputBytes);
    const channelData = a.channelData.map(() => new ArrayType(length));
    let work = 0;
    for (let channel = 0; channel < a.channels; channel++) {
      history.fill(0); coefficients.fill(0); errors.fill(0);
      for (let row = 0; row < projection; row++) rows[row] = row * projection;
      let offset = 0;
      for (let sample = 0; sample < length; sample++) {
        if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const input = round(a.channelData[channel]![sample]!);
        const target = round(b.channelData[channel]![sample]!);
        history[offset] = input;
        let prediction = 0;
        for (let tap = 0; tap < order; tap++) {
          if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const x = history[(offset + tap) % history.length]!;
          prediction = round(prediction + round(coefficients[tap]! * x));
        }
        const error = round(target - prediction);
        channelData[channel]![sample] = mode === 0 ? input : mode === 1 ? target
          : mode === 2 ? error : mode === 3 ? round(input - prediction) : prediction;
        if (mu !== 0) {
          errors.copyWithin(1, 0, projection - 1);
          errors[0] = error;
          for (let i = 0; i < projection; i++) {
            for (let j = i; j < projection; j++) {
              let sum = 0;
              for (let tap = 0; tap < order; tap++) {
                if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
                sum = round(sum + round(history[(offset + i + tap) % history.length]!
                  * history[(offset + j + tap) % history.length]!));
              }
              matrix[i * projection + j] = matrix[j * projection + i] = sum;
            }
            matrix[i * projection + i] = round(matrix[i * projection + i]! + delta);
            permutation[i] = i;
          }
          // Pivoted LU inversion follows FFmpeg's arithmetic and retained row
          // order, including float rounding at every operation.
          for (let i = 0; i < projection; i++) {
            let pivot = i;
            for (let j = i + 1; j < projection; j++) {
              if (Math.abs(matrix[rows[j]! + i]!) > Math.abs(matrix[rows[pivot]! + i]!)) pivot = j;
            }
            if (matrix[rows[pivot]! + i] === 0) throw new Error("aap: singular projection matrix; use a positive delta");
            const previousRow = rows[i]!, previousPermutation = permutation[i]!;
            rows[i] = rows[pivot]!; rows[pivot] = previousRow;
            permutation[i] = permutation[pivot]!; permutation[pivot] = previousPermutation;
            for (let j = i + 1; j < projection; j++) {
              matrix[rows[j]! + i] = round(matrix[rows[j]! + i]! / matrix[rows[i]! + i]!);
              for (let k = i + 1; k < projection; k++) {
                matrix[rows[j]! + k] = round(matrix[rows[j]! + k]!
                  - round(matrix[rows[j]! + i]! * matrix[rows[i]! + k]!));
              }
            }
          }
          for (let j = 0; j < projection; j++) {
            for (let i = 0; i < projection; i++) {
              let value = permutation[i] === j ? 1 : 0;
              for (let k = 0; k < i; k++) value = round(value - round(matrix[rows[i]! + k]! * inverse[k * projection + j]!));
              inverse[i * projection + j] = value;
            }
            for (let i = projection - 1; i >= 0; i--) {
              let value = inverse[i * projection + j]!;
              for (let k = i + 1; k < projection; k++) value = round(value - round(matrix[rows[i]! + k]! * inverse[k * projection + j]!));
              inverse[i * projection + j] = round(value / matrix[rows[i]! + i]!);
            }
          }
          for (let i = 0; i < projection; i++) {
            let sum = 0;
            for (let j = 0; j < projection; j++) sum = round(sum + round(inverse[i * projection + j]! * errors[j]!));
            weights[i] = sum;
          }
          for (let tap = 0; tap < order; tap++) {
            if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            let correction = 0;
            for (let row = 0; row < projection; row++) {
              correction = round(correction + round(history[(offset + tap + row) % history.length]! * weights[row]!));
            }
            coefficients[tap] = round(coefficients[tap]! + round(mu * correction));
          }
        }
        offset = offset === 0 ? history.length - 1 : offset - 1;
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
