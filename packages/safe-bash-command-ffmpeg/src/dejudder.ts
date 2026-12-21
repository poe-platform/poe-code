import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function dejudder(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  timescale: number, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<{ frames: MediaVideoFrame[]; timescale: number }> {
  let cycle = 4;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 && index === 0 ? "cycle" : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "threads" || key === "thread_type" || key === "extra_hw_frames") {
      validateWeaveGenericOption(key, value, "dejudder");
    } else if (key === "cycle") {
      cycle = parseFilterExpression(value, "dejudder", { default: 4, min: 2, max: 240 });
      if (!Number.isFinite(cycle) || cycle < 2 || cycle > 240) throw new Error("dejudder: cycle must be 2..240");
      // Integer AVOptions round ties to even.
      cycle = cycle % 1 === 0.5 ? Math.round(cycle / 2) * 2 : Math.round(cycle);
    } else throw new Error(`dejudder: unsupported option ${key || part}`);
  }
  if (pixelFormat !== "gray" && pixelFormat !== "gray8") throw new Error("dejudder: only 8-bit gray video is supported");

  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0, previous = 0, interval = 0;
  try {
    for (const [index, frame] of frames.entries()) {
      if (index % 256 === 0) await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      const pts = Math.round(frame.ptsSeconds * timescale);
      if (!Number.isSafeInteger(pts)) throw new Error("dejudder: requires finite timestamps");
      if (index === 1) interval = pts - previous;
      if (index > 0 && (interval <= 0 || pts - previous !== interval)) {
        throw new Error("dejudder: irregular timestamps are not supported");
      }
      previous = pts;
      budget.recordFrame(frame.width, frame.height);
      retainedBytes += 128;
      budget.allocateMemory(128);
      // Constant cadence leaves PTS in seconds unchanged. FFmpeg divides the time
      // base by 2*cycle and keeps duration ticks; reuse both retained pixel planes.
      output.push({ ...frame, durationSeconds: frame.durationSeconds / (2 * cycle) });
    }
    return { frames: output, timescale: timescale * 2 * cycle };
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
