import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function interlace(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { scan: "tff", lowpass: "linear" };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["scan", "lowpass"][index] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key && ["threads", "thread_type", "extra_hw_frames"].includes(key)) {
      validateWeaveGenericOption(key, value, "interlace");
    } else if (key === "scan" || key === "lowpass") options[key] = value;
    else throw new Error(`interlace: unsupported option ${key ?? part}`);
  }
  const scan = parseFilterExpression(options.scan, "interlace", { tff: 0, bff: 1 });
  if (!Number.isFinite(scan) || scan < 0 || scan > 1) throw new Error("interlace: scan must be tff or bff");
  const lowpass = parseFilterExpression(options.lowpass, "interlace", { off: 0, linear: 1, complex: 2 });
  if (lowpass !== 0) throw new Error("interlace: only lowpass=off is supported");
  if (pixelFormat !== "gray") throw new Error("interlace: only gray video is supported");
  const topFieldFirst = scan <= 0.5;
  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0;
  try {
    for (let index = 0; index + 1 < frames.length; index += 2) {
      signal?.throwIfAborted();
      const first = frames[index]!, second = frames[index + 1]!;
      if (first.width !== second.width || first.height !== second.height) {
        throw new Error("interlace: adjacent frames must have matching dimensions");
      }
      budget.recordFrame(first.width, first.height);
      const bytes = first.width * first.height * 4;
      retainedBytes += bytes + 128;
      budget.allocateMemory(bytes + 128);
      const data = new Uint8Array(bytes);
      const stride = first.width * 4;
      for (let offset = 0; offset < bytes; offset += 65536) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
        const end = Math.min(offset + 65536, bytes);
        for (let start = offset; start < end;) {
          const row = Math.floor(start / stride);
          const stop = Math.min((row + 1) * stride, end);
          const source = (row % 2 === 0) === topFieldFirst ? first : second;
          data.set(source.data.subarray(start, stop), start);
          start = stop;
        }
      }
      const combined = { ...first, data, durationSeconds: first.durationSeconds + second.durationSeconds,
        interlaced: true, topFieldFirst };
      // Source native planes no longer describe the combined picture.
      delete combined.native;
      output.push(combined);
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
