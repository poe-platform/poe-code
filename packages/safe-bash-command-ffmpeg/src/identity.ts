import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import type { SignalFrame } from "./signalstats.js";

export async function identity(
  main: SignalFrame[], reference: SignalFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<SignalFrame[]> {
  let shortest = false, endall = false, pass = false, repeatLast = true;
  for (const option of argument ? argument.split(":") : []) {
    const separator = option.indexOf("=");
    const key = option.slice(0, separator), value = option.slice(separator + 1);
    if (key === "shortest") shortest = parseFilterBoolean(value, "identity: invalid shortest");
    else if (key === "repeatlast") repeatLast = parseFilterBoolean(value, "identity: invalid repeatlast");
    else if (key === "eof_action") {
      if (value !== "endall" && value !== "repeat" && value !== "pass") throw new Error("identity: unsupported eof_action options");
      endall = value === "endall";
      pass = value === "pass";
    } else throw new Error("identity: unsupported options");
  }
  pass ||= !repeatLast;
  const stop = shortest || endall;
  if (!stop && !pass && (main.length < reference.length || main.length > 0 && reference.length === 0)) {
    throw new Error("identity: inputs must have matching frame counts or a final reference to repeat");
  }
  const output: SignalFrame[] = [];
  let retainedBytes = 0;
  try {
    const count = stop ? Math.min(main.length, reference.length) : main.length;
    for (let index = 0; index < count; index++) {
      const frame = main[index]!;
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      // Reuse the final decoded reference after EOF without retaining pixel copies.
      const other = reference[pass ? index : Math.min(index, reference.length - 1)];
      if (!other) {
        // The input owns the frame and its metadata; retain only the array entry.
        retainedBytes += 8;
        budget.allocateMemory(8);
        output.push(frame);
        continue;
      }
      const size = frame.width * frame.height;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("identity: inputs must have matching dimensions");
      }
      if (index < reference.length && Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("identity: inputs must have matching timestamps and frame durations");
      }
      const planes = frame.native?.format === 8 ? 1 : 3;
      if ([frame, other].some(input => !input.native || ![5, 8].includes(input.native.format) ||
          input.native.format !== frame.native!.format || input.native.rgba !== input.data ||
          input.native.width !== frame.width || input.native.height !== frame.height ||
          input.native.pixels.length !== size * planes)) {
        throw new Error("identity: requires matching native 8-bit YUV444P or grayscale inputs");
      }
      // Decoding accounts for input pixels. Retain only a frame header, an array
      // entry and score metadata; compare native samples without pixel copies.
      let bytes = 1024;
      for (const key in frame.filterMetadata) bytes += 64 + key.length * 2;
      retainedBytes += bytes;
      budget.allocateMemory(bytes);
      const metadata = { ...frame.filterMetadata };
      let average = 0;
      for (let plane = 0; plane < planes; plane++) {
        let equal = 0;
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          const at = plane * size + offset;
          if (frame.native!.pixels[at] === other.native!.pixels[at]) equal++;
        }
        const score = equal / size;
        metadata[`lavfi.identity.identity.${"YUV"[plane]}`] = score.toFixed(6);
        average += score;
      }
      metadata["lavfi.identity.identity_avg"] = (average / planes).toFixed(6);
      output.push({ ...frame, filterMetadata: metadata });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
