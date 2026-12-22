import type { MediaBudgetTracker, MediaTrack } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function recursiveLeastSquaresAudio(
  first: MediaTrack, desired: MediaTrack, filter: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaTrack> {
  const defaults = { order: 16, lambda: 1, delta: 2, out_mode: 2, precision: 0 };
  const options = { ...defaults };
  const bounds = { order: [1, 32767], lambda: [0, 1], delta: [0, 32767], out_mode: [0, 4], precision: [0, 2] };
  const names = Object.keys(options) as (keyof typeof options)[];
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  const fields = argument ? argument.split(":") : [];
  for (const [index, option] of fields.entries()) {
    if (!option && index === fields.length - 1) continue;
    const separator = option.indexOf("=");
    const key = separator < 0 ? names[index] : option.slice(0, separator).trim() as keyof typeof options;
    const text = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (!key || !Object.hasOwn(options, key)) throw new Error(`arls: unsupported option ${key}`);
    const choices = key === "out_mode" ? ["i", "d", "o", "n", "e"] : key === "precision" ? ["auto", "float", "double"] : [];
    const [min, max] = bounds[key];
    let value = parseFilterExpression(text, "arls", {
      min: min!, max: max!, default: defaults[key],
      ...Object.fromEntries(choices.map((choice, i) => [choice, i]))
    });
    if (!text || !Number.isFinite(value) || value < min! || value > max!) throw new Error(`arls: invalid ${key}`);
    if (key === "lambda" || key === "delta") value = Math.fround(value);
    else {
      const floor = Math.floor(value);
      value = value - floor === 0.5 ? floor + floor % 2 : Math.round(value);
    }
    options[key] = value;
  }
  const a = first.decodedAudio, b = desired.decodedAudio;
  if (!a || !b) throw new Error("arls requires decoded PCM audio");
  if (a.sampleRate !== b.sampleRate || a.channels !== b.channels || a.channelMask !== b.channelMask) {
    throw new Error("arls requires matching sample rates and channel layouts");
  }
  signal?.throwIfAborted(); budget.checkCpu();
  const length = Math.min(a.channelData[0]!.length, b.channelData[0]!.length);
  budget.checkSamples(length);
  budget.checkDuration(length / a.sampleRate);
  const double = options.precision === 2 || (options.precision === 0 && a.channelData[0] instanceof Float64Array);
  const ArrayType = double ? Float64Array : Float32Array;
  const round = double ? (value: number) => value : Math.fround;
  const { order, lambda, delta, out_mode: mode } = options;
  // FFmpeg starts at the end of its aligned history, then wraps at order.
  const initialOffset = Math.ceil(order / 16) * 16 - 1;
  const historyLength = initialOffset + 1 + order;
  // Reuse scratch across channels; only the output survives the filter.
  const scratchBytes = (order * order + historyLength + 3 * order) * ArrayType.BYTES_PER_ELEMENT;
  let outputBytes = 0;
  try {
    budget.allocateMemory(scratchBytes);
    const history = new ArrayType(historyLength);
    const coefficients = new ArrayType(order);
    const covariance = new ArrayType(order * order);
    const projected = new ArrayType(order);
    const gains = new ArrayType(order);
    outputBytes = length * a.channels * ArrayType.BYTES_PER_ELEMENT;
    budget.allocateMemory(outputBytes);
    const channelData = a.channelData.map(() => new ArrayType(length));
    let work = 0;
    for (let channel = 0; channel < a.channels; channel++) {
      history.fill(0); coefficients.fill(0);
      for (let index = 0; index < covariance.length; index++) {
        if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        covariance[index] = index % (order + 1) === 0 ? delta : 0;
      }
      let offset = initialOffset;
      for (let sample = 0; sample < length; sample++) {
        if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const input = round(a.channelData[channel]![sample]!);
        const target = round(b.channelData[channel]![sample]!);
        history[offset] = history[offset + order] = input;
        let prediction = 0;
        // Sum in physical history order, as FFmpeg does for the FIR output.
        // The first order samples remain zero during aligned startup.
        for (let tap = 0; offset < order && tap < order; tap++) {
          if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          prediction = round(prediction + round(history[tap]! * coefficients[(order - offset + tap) % order]!));
        }
        const error = round(target - prediction);
        channelData[channel]![sample] = mode === 0 ? input : mode === 1 ? target
          : mode === 2 ? error : mode === 3 ? round(input - prediction) : prediction;
        let denominator = lambda;
        for (let row = 0; row < order; row++) {
          let sum = 0;
          for (let column = 0; column < order; column++) {
            if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            sum = round(sum + round(covariance[row * order + column]! * history[offset + column]!));
          }
          projected[row] = sum;
          denominator = round(denominator + round(sum * history[offset + row]!));
        }
        const inverse = round(1 / denominator);
        for (let tap = 0; tap < order; tap++) {
          if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          gains[tap] = round(projected[tap]! * inverse);
          coefficients[tap] = round(coefficients[tap]! + round(gains[tap]! * error));
        }
        // FFmpeg symmetrizes the rank-one correction and multiplies by lambda.
        // The projection is unchanged until this step, so no second matrix or
        // duplicate matrix-vector product is needed.
        for (let row = 0; row < order; row++) {
          for (let column = 0; column < order; column++) {
            if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const correction = round(round(round(gains[row]! * projected[column]!)
              + round(gains[column]! * projected[row]!)) * 0.5);
            const index = row * order + column;
            covariance[index] = round(round(covariance[index]! - correction) * lambda);
          }
        }
        offset = offset === 0 ? order - 1 : offset - 1;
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
