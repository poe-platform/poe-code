import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function kerndeint(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { thresh: 10, map: 0, order: 0, sharp: 0, twoway: 0 };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["thresh", "map", "order", "sharp", "twoway"][index] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "threads" || key === "thread_type" || key === "extra_hw_frames") {
      validateWeaveGenericOption(key, value, "kerndeint");
    } else if (key === "thresh" || key === "map" || key === "order" || key === "sharp" || key === "twoway") {
      const number = parseFilterExpression(value, "kerndeint", { true: 1, false: 0, yes: 1, no: 0, on: 1, off: 0 });
      if (!Number.isInteger(number) || number < 0 || number > (key === "thresh" ? 255 : 1)) {
        throw new Error(`kerndeint: invalid ${key}`);
      }
      options[key] = number;
    } else throw new Error(`kerndeint: unsupported option ${key ?? part}`);
  }
  const { thresh, map, order, sharp, twoway } = options;
  if (sharp || twoway) throw new Error("kerndeint: sharp and twoway are unsupported");
  if (pixelFormat !== "gray") throw new Error("kerndeint: only 8-bit gray video is supported");

  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0, work = 0;
  try {
    for (const [index, frame] of frames.entries()) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const { width, height } = frame;
      if (height < 4 || height % 2) throw new Error("kerndeint: requires an even height of at least 4 rows");
      const previous = frames[Math.max(0, index - 1)]!;
      if (previous.width !== width || previous.height !== height) throw new Error("kerndeint: adjacent frames must have matching dimensions");
      const sources = [frame, previous].map(source => {
        const native = source.native;
        return native?.rgba === source.data && native.width === width && native.height === height && native.format === 8
          ? { pixels: native.pixels, stride: 1 } : { pixels: source.data, stride: 4 };
      });
      const sample = (source: number, x: number, y: number): number => source === 1 && index === 0
        ? 0 : sources[source]!.pixels[(y * width + x) * sources[source]!.stride]!;
      budget.recordFrame(width, height);
      const bytes = width * height * 5 + 128;
      retainedBytes += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(width * height), data = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          let value = sample(0, x, y);
          if (y % 2 === order) {
            if (y < 4 || y >= height - 4) value = sample(0, x, y + 1 - 2 * order);
            else if (thresh === 0 || index === 0 || Math.abs(sample(1, x, y) - value) > thresh ||
              Math.abs(sample(1, x, y - 1) - sample(0, x, y - 1)) > thresh ||
              Math.abs(sample(1, x, y + 1) - sample(0, x, y + 1)) > thresh) {
              // Gray input negotiates packed RGB in FFmpeg, so interpolation uses the full byte range.
              value = map ? 255 : Math.max(0, Math.min(255,
                (8 * (sample(0, x, y - 1) + sample(0, x, y + 1)) + 2 * sample(1, x, y)
                  - sample(1, x, y - 2) - sample(1, x, y + 2)) >> 4));
            }
          }
          const offset = y * width + x;
          pixels[offset] = value;
          data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = value;
          data[offset * 4 + 3] = 255;
        }
      }
      const filtered = { ...frame, data, interlaced: false,
        native: { pixels, rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1 } };
      output.push(filtered);
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
