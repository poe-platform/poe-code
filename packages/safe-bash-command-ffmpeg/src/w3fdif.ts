import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function w3fdif(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { filter: "complex", mode: "field", parity: "auto", deint: "all" };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["filter", "mode", "parity", "deint"][index] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "threads" || key === "thread_type" || key === "extra_hw_frames") {
      validateWeaveGenericOption(key, value, "w3fdif");
    } else if (key === "filter" || key === "mode" || key === "parity" || key === "deint") options[key] = value;
    else throw new Error(`w3fdif: unsupported option ${key ?? part}`);
  }
  const filter = parseFilterExpression(options.filter, "w3fdif", { simple: 0, complex: 1 });
  const mode = parseFilterExpression(options.mode, "w3fdif", { frame: 0, field: 1 });
  const parity = parseFilterExpression(options.parity, "w3fdif", { auto: -1, tff: 0, bff: 1 });
  const deint = parseFilterExpression(options.deint, "w3fdif", { all: 0, interlaced: 1 });
  if (filter !== 0 && filter !== 1) throw new Error("w3fdif: filter must be simple or complex");
  if (mode !== 0 && mode !== 1) throw new Error("w3fdif: mode must be frame or field");
  if (!Number.isInteger(parity) || parity < -1 || parity > 1) throw new Error("w3fdif: parity must be auto, tff or bff");
  if (deint !== 0 && deint !== 1) throw new Error("w3fdif: deint must be all or interlaced");
  if (pixelFormat !== "gray") throw new Error("w3fdif: only 8-bit gray video is supported");

  // PH-2071 low/high vertical-frequency coefficients, scaled by 32768.
  const low = filter ? [-852, 17236, 17236, -852] : [16384, 16384];
  const high = filter ? [1016, -3801, 5570, -3801, 1016] : [-2048, 4096, -2048];
  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0, work = 0;
  try {
    for (const [index, frame] of frames.entries()) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const { width, height } = frame;
      if (height < 3) throw new Error("w3fdif: requires at least 3 rows");
      const previous = frames[Math.max(0, index - 1)]!, next = frames[Math.min(frames.length - 1, index + 1)]!;
      if (previous.width !== width || previous.height !== height || next.width !== width || next.height !== height) {
        throw new Error("w3fdif: adjacent frames must have matching dimensions");
      }
      const metadata = frame as MediaVideoFrame & { interlaced?: boolean; topFieldFirst?: boolean };
      const durationSeconds = frame.durationSeconds / (mode + 1);
      if (deint && !metadata.interlaced) {
        budget.recordFrame(width, height);
        retainedBytes += 128;
        budget.allocateMemory(128);
        output.push({ ...frame, durationSeconds });
        continue;
      }
      const firstField = parity === -1 ? (metadata.interlaced && !metadata.topFieldFirst ? 1 : 0) : parity;
      // Borrow at most three input planes; upstream edits invalidate native planes.
      const sources = [previous, frame, next].map(source => {
        const native = source.native;
        return native?.rgba === source.data && native.width === width && native.height === height && native.format === 8
          ? { pixels: native.pixels, stride: 1 } : { pixels: source.data, stride: 4 };
      });
      const sample = (source: number, x: number, y: number): number => {
        // Extend each field independently at the top and bottom edges.
        const first = y & 1, last = height - 1 - ((height - 1 - first) & 1);
        return sources[source]!.pixels[(Math.max(first, Math.min(last, y)) * width + x) * sources[source]!.stride]!;
      };
      for (let fieldIndex = 0; fieldIndex <= mode; fieldIndex++) {
        const field = firstField ^ fieldIndex, adjacent = fieldIndex ? 2 : 0;
        budget.recordFrame(width, height);
        const bytes = width * height * 5 + 128;
        retainedBytes += bytes;
        budget.allocateMemory(bytes);
        const pixels = new Uint8Array(width * height), data = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          let value = sample(1, x, y);
          work += 5;
          if (y % 2 !== field) {
            let sum = 0;
            for (let tap = 0; tap < low.length; tap++) sum += low[tap]! * sample(1, x, y + 1 + tap * 2 - low.length);
            for (let tap = 0; tap < high.length; tap++) {
              const row = y + 1 + tap * 2 - high.length;
              sum += high[tap]! * (sample(1, x, row) + sample(adjacent, x, row));
            }
            work += low.length + 2 * high.length;
            value = Math.max(0, Math.min(255, sum >> 15));
          }
          const offset = y * width + x;
          pixels[offset] = value;
          data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = value;
          data[offset * 4 + 3] = 255;
        }
        // EOF repeats the final neighbor and extrapolates its timestamp.
        const interval = index + 1 < frames.length ? next.ptsSeconds - frame.ptsSeconds
          : index > 0 ? frame.ptsSeconds - previous.ptsSeconds : frame.durationSeconds;
        output.push({ ...frame, data, interlaced: false,
          ptsSeconds: frame.ptsSeconds + fieldIndex * interval / 2, durationSeconds,
          native: { pixels, rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1 }
        } as MediaVideoFrame);
      }
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
