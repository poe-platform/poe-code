import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import type { SignalFrame } from "./signalstats.js";

export async function msad(
  main: SignalFrame[], reference: SignalFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<SignalFrame[]> {
  let shortest = false, endall = false, pass = false, repeatLast = true, nearest = false;
  for (const option of argument ? argument.split(":") : []) {
    const separator = option.indexOf("=");
    const key = option.slice(0, separator), value = option.slice(separator + 1);
    if (key === "shortest") shortest = parseFilterBoolean(value, "msad: invalid shortest");
    else if (key === "repeatlast") repeatLast = parseFilterBoolean(value, "msad: invalid repeatlast");
    else if (key === "ts_sync_mode") {
      if (value !== "default" && value !== "nearest") throw new Error("msad: unsupported ts_sync_mode");
      nearest = value === "nearest";
    } else if (key === "eof_action" && (value === "endall" || value === "repeat" || value === "pass")) {
      endall = value === "endall";
      pass = value === "pass";
    } else throw new Error("msad: unsupported options");
  }
  pass ||= !repeatLast;
  const stop = shortest || endall;
  if (!stop && !pass && main.length > 0 && reference.length === 0) {
    throw new Error("msad: inputs must have matching frame counts or a final reference to repeat");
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
        // The input owns the frame and its metadata; retain only the array entry.
        retainedBytes += 8;
        budget.allocateMemory(8);
        output.push(frame);
        continue;
      }
      const size = frame.width * frame.height;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("msad: inputs must have matching dimensions");
      }
      const planes = frame.native?.format === 8 ? 1 : 3;
      if ([frame, other].some(input => !input.native || ![5, 8].includes(input.native.format) ||
          input.native.format !== frame.native!.format || input.native.rgba !== input.data ||
          input.native.width !== frame.width || input.native.height !== frame.height ||
          input.native.pixels.length !== size * planes)) {
        throw new Error("msad: requires matching native 8-bit YUV444P or grayscale inputs");
      }
      // Decoding meters the input frames and pixels. Retain only a frame header,
      // array entry and score metadata; compare native samples without pixel copies.
      let bytes = 1024;
      for (const key in frame.filterMetadata) bytes += 64 + key.length * 2;
      retainedBytes += bytes;
      budget.allocateMemory(bytes);
      const metadata = { ...frame.filterMetadata };
      let average = 0;
      for (let plane = 0; plane < planes; plane++) {
        let difference = 0;
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          const at = plane * size + offset;
          difference += Math.abs(frame.native!.pixels[at]! - other.native!.pixels[at]!);
        }
        const score = difference / (size * 255);
        metadata[`lavfi.msad.msad.${"YUV"[plane]}`] = score.toFixed(6);
        average += score;
      }
      metadata["lavfi.msad.msad_avg"] = (average / planes).toFixed(6);
      output.push({ ...frame, ptsSeconds: timing.ptsSeconds, filterMetadata: metadata });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
