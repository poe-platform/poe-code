import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function estdif(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { mode: "field", parity: "auto", deint: "all", mcost: "1" };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["mode", "parity", "deint", "rslope", "redge", "ecost", "mcost", "dcost", "interp"][index] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "threads" || key === "thread_type" || key === "extra_hw_frames") {
      validateWeaveGenericOption(key, value, "estdif");
    } else if (key === "mode" || key === "parity" || key === "deint" || key === "mcost") options[key] = value;
    else if (key === "rslope" || key === "redge" || key === "ecost" || key === "dcost" || key === "interp") {
      const expected = key === "redge" || key === "ecost" ? 2 : 1;
      const parsed = parseFilterExpression(value, "estdif", key === "interp" ? { "2p": 0, "4p": 1, "6p": 2 } : {});
      if (parsed !== expected) throw new Error(`estdif: only ${key}=${expected} is supported`);
    }
    else throw new Error(`estdif: unsupported option ${key ?? part}`);
  }
  const mode = parseFilterExpression(options.mode, "estdif", { frame: 0, field: 1 });
  if (mode !== 0) throw new Error("estdif: only mode=frame is supported");
  const parity = parseFilterExpression(options.parity, "estdif", { auto: -1, tff: 0, bff: 1 });
  if (!Number.isInteger(parity) || parity < -1 || parity > 1) throw new Error("estdif: parity must be auto, tff or bff");
  const deint = parseFilterExpression(options.deint, "estdif", { all: 0, interlaced: 1 });
  if (deint !== 0 && deint !== 1) throw new Error("estdif: deint must be all or interlaced");
  const mcost = parseFilterExpression(options.mcost, "estdif", {});
  if (!Number.isInteger(mcost) || mcost < 0 || mcost > 50) throw new Error("estdif: mcost must be an integer from 0 to 50");
  if (pixelFormat !== "gray") throw new Error("estdif: only 8-bit gray video is supported");

  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0, work = 0;
  try {
    for (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const { width, height } = frame;
      if (height < 3) throw new Error("estdif: requires at least 3 rows");
      const metadata = frame as MediaVideoFrame & { interlaced?: boolean; topFieldFirst?: boolean };
      if (deint && !metadata.interlaced) { output.push(frame); continue; }
      const field = parity === -1 ? (metadata.interlaced && !metadata.topFieldFirst ? 1 : 0) : parity;
      const native = frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height && frame.native.format === 8
        ? frame.native : undefined;
      const source = native?.pixels ?? frame.data, stride = native ? 1 : 4;
      const sample = (x: number, y: number): number => source[(y * width + Math.max(0, Math.min(width - 1, x))) * stride]!;
      budget.recordFrame(width, height);
      const bytes = width * height * 5 + 128;
      retainedBytes += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(width * height), data = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) {
        signal?.throwIfAborted();
        budget.checkCpu();
        // Clamp vertically to the nearest row of the retained field.
        const first = 1 - y % 2, last = height - 1 - ((height - 1 - first) % 2);
        const above = Math.max(first, y - 1), below = Math.min(last, y + 1);
        const above3 = Math.max(first, y - 3), below3 = Math.min(last, y + 3);
        let slope = 0;
        for (let x = 0; x < width; x++) {
          if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          let value = sample(x, y);
          work++;
          if (y % 2 !== field) {
            let best = Infinity, nextSlope = slope;
            // Default search: radius one around the preceding slope, plus zero
            // when that neighborhood no longer includes it. Strict ties retain
            // the first candidate, matching the left-to-right edge trace.
            for (let search = Math.abs(slope) > 1 ? 0 : 1; search < 2; search++) {
              const center = search === 0 ? 0 : slope;
              for (let candidate = center - 1; candidate <= center + 1; candidate++) {
                let difference = 0;
                for (let offset = -2; offset <= 2; offset++) {
                  const left = x + candidate + offset, right = x - candidate + offset;
                  difference += Math.abs(sample(left, above) - sample(right, below))
                    + Math.abs(sample(left, above3) - sample(right, above))
                    + Math.abs(sample(left, below) - sample(right, below3));
                }
                const middle = (sample(x + candidate, above) + sample(x - candidate, below) + 1) >> 1;
                const cost = 2 * difference + mcost * (Math.abs(sample(x, above) - middle)
                  + Math.abs(sample(x, below) - middle)) + Math.abs(candidate);
                if (cost < best) { best = cost; nextSlope = candidate; }
                work += 19;
              }
            }
            slope = nextSlope;
            // Four-point interpolation with FFmpeg's integer rounding and clipping.
            value = Math.max(0, Math.min(255, (9 * (sample(x + slope, above) + sample(x - slope, below))
              - sample(x + 3 * slope, above3) - sample(x - 3 * slope, below3) + 8) >> 4));
          }
          const offset = y * width + x;
          pixels[offset] = value;
          data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = value;
          data[offset * 4 + 3] = 255;
        }
      }
      output.push({ ...frame, data, interlaced: false,
        native: { ...native, pixels, rgba: data, width, height, format: 8,
          colorspace: native?.colorspace ?? 5, fullRange: native?.fullRange ?? 1 } } as MediaVideoFrame);
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
