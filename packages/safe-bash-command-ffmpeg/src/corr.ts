import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import type { SignalFrame } from "./signalstats.js";

export async function corr(
  main: SignalFrame[], reference: SignalFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<SignalFrame[]> {
  let shortest = false, endall = false, pass = false, repeatLast = true, nearest = false;
  for (const option of argument ? argument.split(":") : []) {
    const separator = option.indexOf("=");
    const key = option.slice(0, separator), value = option.slice(separator + 1);
    if (key === "shortest") shortest = parseFilterBoolean(value, "corr: invalid shortest");
    else if (key === "repeatlast") repeatLast = parseFilterBoolean(value, "corr: invalid repeatlast");
    else if (key === "ts_sync_mode") {
      if (value !== "default" && value !== "nearest") throw new Error("corr: unsupported ts_sync_mode");
      nearest = value === "nearest";
    } else if (key === "eof_action" && (value === "endall" || value === "repeat" || value === "pass")) {
      endall = value === "endall";
      pass = value === "pass";
    }
    else throw new Error("corr: unsupported options");
  }
  pass ||= !repeatLast;
  const stop = shortest || endall;
  if (!stop && !pass && main.length > 0 && reference.length === 0) {
    throw new Error("corr: inputs must have matching frame counts or a final reference to repeat");
  }
  const output: SignalFrame[] = [];
  const lastReferencePts = reference.at(-1)?.ptsSeconds ?? -Infinity;
  let retainedBytes = 0, referenceIndex = -1;
  try {
    for (let index = 0; index < main.length || !stop && !pass && referenceIndex + 1 < reference.length; index++) {
      const frame = main[index] ?? main.at(-1);
      if (!frame) break;
      // Main timestamps drive output until EOF, then remaining reference timestamps
      // drive repetitions of the last main picture without copying decoded pixels.
      const timing = main[index] ?? reference[referenceIndex + 1]!;
      if (stop && timing.ptsSeconds > lastReferencePts + 1e-9) break;
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      while (reference[referenceIndex + 1]) {
        const next = reference[referenceIndex + 1]!, previous = reference[referenceIndex];
        // Midpoint ties retain the earlier reference.
        if (next.ptsSeconds > timing.ptsSeconds + 1e-9 && !(nearest && previous &&
            next.ptsSeconds - timing.ptsSeconds < timing.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
        referenceIndex++;
        if ((referenceIndex + 1) % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
      }
      if (index >= main.length) budget.recordFrame(frame.width, frame.height);
      const other = pass && timing.ptsSeconds > lastReferencePts + 1e-9 ? undefined : reference[referenceIndex];
      if (!other) {
        // The input owns its frame and metadata; retain only the array entry.
        retainedBytes += 8;
        budget.allocateMemory(8);
        output.push(frame);
        continue;
      }
      const size = frame.width * frame.height;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("corr: inputs must have matching dimensions");
      }
      const planes = frame.native?.format === 8 ? 1 : 3;
      if ([frame, other].some(input => !input.native || ![5, 8].includes(input.native.format) ||
          input.native.format !== frame.native!.format || input.native.rgba !== input.data ||
          input.native.width !== frame.width || input.native.height !== frame.height ||
          input.native.pixels.length !== size * planes)) {
        throw new Error("corr: requires matching native 8-bit YUV444P or grayscale inputs");
      }
      // Decoding meters input frames and pixels. Reuse their buffers and reserve only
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
      output.push({ ...frame, ptsSeconds: timing.ptsSeconds, filterMetadata: metadata });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
