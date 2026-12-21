import { type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function amplify(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const defaults = { radius: 2, factor: 2, threshold: 10, tolerance: 0, low: 65535, high: 65535, planes: 7 };
  const options = { ...defaults };
  let position = 0;
  for (const option of argument ? argument.split(":") : []) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? Object.keys(defaults)[position++] : option.slice(0, separator).trim();
    if (!key || !Object.hasOwn(defaults, key)) throw new Error(`amplify: unsupported option ${key}`);
    const name = key as keyof typeof defaults;
    const min = name === "radius" ? 1 : 0;
    const max = name === "radius" ? 63 : name === "planes" ? 15 : 65535;
    const value = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "amplify", {
      min, max, default: defaults[name], none: 0
    });
    if (!Number.isFinite(value) || value < min || value > max || name === "planes" && !Number.isInteger(value)) {
      throw new RangeError(`amplify: invalid ${name}`);
    }
    options[name] = name === "radius" ? (value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value)) : Math.fround(value);
  }

  const size = 2 * options.radius + 1;
  const scale = Math.fround(1 / size);
  const output: MediaVideoFrame[] = [];
  let allocated = 0;
  let work = 0;
  try {
    for (const [index, incoming] of frames.entries()) {
      signal?.throwIfAborted();
      budget.checkCpu();
      if (++work % 1024 === 0) await yieldTurn(signal);
      const native = incoming.native;
      const retained = native?.rgba === incoming.data && native.width === incoming.width && native.height === incoming.height;
      if (retained ? native.format !== 8 : pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("amplify: only 8-bit grayscale input is supported");
      }
      if (incoming.width !== frames[0]!.width || incoming.height !== frames[0]!.height) {
        throw new Error("amplify: frames must have matching dimensions");
      }
      // The input already owns the retained frames. Index that storage directly:
      // FFmpeg fills its window, shifts once before emitting, and never drains it.
      if (index < size) continue;
      const start = index - size + 1;
      const first = frames[start]!;
      const center = frames[start + options.radius]!;
      if (!(options.planes & 1)) {
        allocated += 192;
        budget.allocateMemory(192);
        output.push({ ...center, ptsSeconds: first.ptsSeconds });
        continue;
      }
      const length = center.width * center.height;
      allocated += length * 5 + 192;
      budget.allocateMemory(length * 5 + 192);
      const pixels = new Uint8Array(length);
      const data = new Uint8Array(length * 4);
      for (let pixel = 0; pixel < length; pixel++) {
        let sum = 0;
        let source = 0;
        for (let n = start; n <= index; n++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const frame = frames[n]!;
          const native = frame.native;
          const value = native?.rgba === frame.data && native.width === frame.width && native.height === frame.height
            ? native.pixels[pixel]! : frame.data[pixel * 4]!;
          sum += value;
          if (n === start + options.radius) source = value;
        }
        const difference = Math.fround(source - Math.fround(sum * scale));
        const absolute = Math.abs(difference);
        let value = source;
        if (absolute < options.threshold && absolute > options.tolerance) {
          const amount = Math.min(Math.fround(absolute * options.factor), Math.trunc(difference >= 0 ? options.high : options.low));
          const amplified = Math.fround(source + (difference >= 0 ? amount : -amount));
          const rounded = amplified % 1 === 0.5 ? 2 * Math.round(amplified / 2) : Math.round(amplified);
          value = Math.max(0, Math.min(255, rounded));
        }
        pixels[pixel] = value;
        data[pixel * 4] = data[pixel * 4 + 1] = data[pixel * 4 + 2] = value;
        data[pixel * 4 + 3] = 255;
      }
      output.push({ ...first, data, native: {
        ...first.native, width: first.width, height: first.height, format: 8,
        colorspace: first.native?.colorspace ?? 5, fullRange: first.native?.fullRange ?? 1, pixels, rgba: data
      } });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(allocated);
    throw error;
  }
}
