import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import type { SignalFrame } from "./signalstats.js";

export async function corr(
  main: SignalFrame[], reference: SignalFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<SignalFrame[]> {
  let shortest = false, endall = false, pass = false, repeatLast = true;
  for (const option of argument ? argument.split(":") : []) {
    const separator = option.indexOf("=");
    const key = option.slice(0, separator), value = option.slice(separator + 1);
    if (key === "shortest") shortest = parseFilterBoolean(value, "corr: invalid shortest");
    else if (key === "repeatlast") repeatLast = parseFilterBoolean(value, "corr: invalid repeatlast");
    else if (key === "eof_action" && (value === "endall" || value === "repeat" || value === "pass")) {
      endall = value === "endall";
      pass = value === "pass";
    }
    else throw new Error("corr: unsupported options");
  }
  pass ||= !repeatLast;
  const stop = shortest || endall;
  if (!stop && !pass && (reference.length > main.length || main.length > 0 && reference.length === 0)) {
    throw new Error("corr: inputs must have matching frame counts or a final reference to repeat");
  }
  const count = stop ? Math.min(main.length, reference.length) : main.length;
  const output: SignalFrame[] = [];
  let retainedBytes = 0;
  try {
    for (let index = 0; index < count; index++) {
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      const frame = main[index]!;
      if (pass && index >= reference.length) {
        // The input owns its frame and metadata; retain only the array entry.
        retainedBytes += 8;
        budget.allocateMemory(8);
        output.push(frame);
        continue;
      }
      const other = reference[Math.min(index, reference.length - 1)]!;
      const size = frame.width * frame.height;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("corr: inputs must have matching dimensions");
      }
      if (index < reference.length && Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("corr: inputs must have matching timestamps and frame durations");
      }
      const planes = frame.native?.format === 8 ? 1 : 3;
      if ([frame, other].some(input => !input.native || ![5, 8].includes(input.native.format) ||
          input.native.format !== frame.native!.format || input.native.rgba !== input.data ||
          input.native.width !== frame.width || input.native.height !== frame.height ||
          input.native.pixels.length !== size * planes)) {
        throw new Error("corr: requires matching native 8-bit YUV444P or grayscale inputs");
      }
      // Decoding meters frames and pixels. Reuse their buffers and reserve only
      // the output header, array entry and per-frame measurement metadata.
      let bytes = 1024;
      for (const key in frame.filterMetadata) bytes += 64 + key.length * 2;
      retainedBytes += bytes;
      budget.allocateMemory(bytes);
      const metadata = { ...frame.filterMetadata };
      const scale = Math.fround(1 / 255);
      let average = 0;
      for (let plane = 0; plane < planes; plane++) {
        let sum1 = 0, sum2 = 0;
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          const at = plane * size + offset;
          sum1 += frame.native!.pixels[at]!;
          sum2 += other.native!.pixels[at]!;
        }
        const mean1 = Math.fround(scale * (sum1 / size)), mean2 = Math.fround(scale * (sum2 / size));
        let product = 0, square1 = 0, square2 = 0;
        // FFmpeg accumulates centered products in float, then normalizes in double.
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          const at = plane * size + offset;
          const first = Math.fround(Math.fround(scale * frame.native!.pixels[at]!) - mean1);
          const second = Math.fround(Math.fround(scale * other.native!.pixels[at]!) - mean2);
          product = Math.fround(product + Math.fround(first * second));
          square1 = Math.fround(square1 + Math.fround(first * first));
          square2 = Math.fround(square2 + Math.fround(second * second));
        }
        const denominator = Math.sqrt(square1 * square2);
        const score = denominator > 0 ? Math.max(-1, Math.min(1, product / denominator)) : 0;
        metadata[`lavfi.corr.corr.${"YUV"[plane]}`] = Math.fround(score).toFixed(6);
        average += score;
      }
      metadata["lavfi.corr.corr_avg"] = Math.fround(average / planes).toFixed(6);
      output.push({ ...frame, filterMetadata: metadata });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
