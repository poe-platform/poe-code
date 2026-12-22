import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function yadif(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<{ frames: MediaVideoFrame[]; rateMultiplier: number }> {
  const options = { mode: "send_frame", parity: "auto", deint: "all" };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  let positional = 0;
  for (const part of parts) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["mode", "parity", "deint"][positional++] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "threads" || key === "thread_type" || key === "extra_hw_frames") {
      validateWeaveGenericOption(key, value, "yadif");
    } else if (key === "mode" || key === "parity" || key === "deint") options[key] = value;
    else throw new Error(`yadif: unsupported option ${key ?? part}`);
  }
  const mode = parseFilterExpression(options.mode, "yadif", { send_frame: 0, send_field: 1 });
  if (mode !== 0 && mode !== 1) throw new Error("yadif: mode must be send_frame or send_field");
  const parity = parseFilterExpression(options.parity, "yadif", { auto: -1, tff: 0, bff: 1 });
  if (!Number.isInteger(parity) || parity < -1 || parity > 1) throw new Error("yadif: parity must be auto, tff or bff");
  const deint = parseFilterExpression(options.deint, "yadif", { all: 0, interlaced: 1 });
  if (deint !== 0 && deint !== 1) throw new Error("yadif: deint must be all or interlaced");
  if (pixelFormat !== "gray") throw new Error("yadif: only 8-bit gray video is supported");

  const output: MediaVideoFrame[] = [];
  const rateMultiplier = mode + 1;
  let retainedBytes = 0, work = 0;
  try {
    for (const [index, frame] of frames.entries()) {
      signal?.throwIfAborted();
      budget.checkCpu();
      if (++work % 4096 === 0) await yieldTurn(signal);
      const { width, height } = frame;
      if (width < 3 || height < 3) throw new Error("yadif: requires at least 3 columns and 3 rows");
      const previous = frames[Math.max(0, index - 1)]!, next = frames[Math.min(frames.length - 1, index + 1)]!;
      if (previous.width !== width || previous.height !== height || next.width !== width || next.height !== height) {
        throw new Error("yadif: adjacent frames must have matching dimensions");
      }
      const metadata = frame as MediaVideoFrame & { interlaced?: boolean; topFieldFirst?: boolean };
      if (deint && !metadata.interlaced) {
        budget.recordFrame(width, height);
        retainedBytes += 8;
        budget.allocateMemory(8);
        output.push(frame);
        continue;
      }
      const firstField = parity === -1 ? (metadata.interlaced && !metadata.topFieldFirst ? 1 : 0) : parity;
      // Only the previous, current and next input planes are read; none are copied.
      const sources = [previous, frame, next].map(source => {
        const native = source.native;
        return native?.rgba === source.data && native.width === width && native.height === height && native.format === 8
          ? { pixels: native.pixels, stride: 1 } : { pixels: source.data, stride: 4 };
      });
      const sample = (source: number, x: number, y: number): number => sources[source]!.pixels[(y * width + x) * sources[source]!.stride]!;
      for (let fieldIndex = 0; fieldIndex < rateMultiplier; fieldIndex++) {
        const field = firstField ^ fieldIndex;
        budget.recordFrame(width, height);
        const bytes = width * height * 5 + 128;
        retainedBytes += bytes;
        budget.allocateMemory(bytes);
        const pixels = new Uint8Array(width * height), data = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) {
          const above = y ? y - 1 : y + 1, below = y + 1 < height ? y + 1 : y - 1;
          for (let x = 0; x < width; x++) {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            let value = sample(1, x, y);
            if (y % 2 !== field) {
              const upper = sample(1, x, above), lower = sample(1, x, below);
              // The first field straddles previous/current; the second straddles current/next.
              const center = (sample(fieldIndex, x, y) + sample(fieldIndex + 1, x, y)) >> 1;
              let difference = Math.max(Math.abs(sample(fieldIndex, x, y) - sample(fieldIndex + 1, x, y)) >> 1,
                (Math.abs(sample(0, x, above) - upper) + Math.abs(sample(0, x, below) - lower)) >> 1,
                (Math.abs(sample(2, x, above) - upper) + Math.abs(sample(2, x, below) - lower)) >> 1);
              value = (upper + lower) >> 1;
              if (x >= 3 && x + 3 < width) {
                let score = Math.abs(sample(1, x - 1, above) - sample(1, x - 1, below)) + Math.abs(upper - lower)
                  + Math.abs(sample(1, x + 1, above) - sample(1, x + 1, below)) - 1;
                for (const direction of [-1, 1]) {
                  for (let distance = 1; distance <= 2; distance++) {
                    const offset = direction * distance;
                    const candidate = Math.abs(sample(1, x - 1 + offset, above) - sample(1, x - 1 - offset, below))
                      + Math.abs(sample(1, x + offset, above) - sample(1, x - offset, below))
                      + Math.abs(sample(1, x + 1 + offset, above) - sample(1, x + 1 - offset, below));
                    if (candidate >= score) break;
                    score = candidate;
                    value = (sample(1, x + offset, above) + sample(1, x - offset, below)) >> 1;
                  }
                }
              }
              // Near the second/penultimate row the two-row temporal stencil is unavailable.
              if (y !== 1 && y + 2 !== height) {
                const upper2 = 2 * above - y, lower2 = 2 * below - y;
                const b = ((sample(fieldIndex, x, upper2) + sample(fieldIndex + 1, x, upper2)) >> 1) - upper;
                const f = ((sample(fieldIndex, x, lower2) + sample(fieldIndex + 1, x, lower2)) >> 1) - lower;
                difference = Math.max(difference, Math.min(center - lower, center - upper, Math.max(b, f)),
                  -Math.max(center - lower, center - upper, Math.min(b, f)));
              }
              value = Math.max(center - difference, Math.min(center + difference, value));
            }
            const offset = y * width + x;
            pixels[offset] = value;
            data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = value;
            data[offset * 4 + 3] = 255;
          }
        }
        // Flush the last field using an extrapolated next timestamp and repeated last pixels.
        const nextPts = index + 1 < frames.length ? next.ptsSeconds : 2 * frame.ptsSeconds - previous.ptsSeconds;
        const filtered = { ...frame, data, interlaced: false,
          ptsSeconds: fieldIndex ? (frame.ptsSeconds + nextPts) / 2 : frame.ptsSeconds,
          durationSeconds: frame.durationSeconds / rateMultiplier,
          native: { pixels, rgba: data, width, height, format: 8,
            colorspace: frame.native?.colorspace ?? 5, fullRange: frame.native?.fullRange ?? 1 }
        };
        output.push(filtered);
      }
    }
    return { frames: output, rateMultiplier };
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
