import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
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
  let format: number | undefined;
  try {
    for (const [index, incoming] of frames.entries()) {
      signal?.throwIfAborted();
      budget.checkCpu();
      if (++work % 1024 === 0) await yieldTurn(signal);
      const native = incoming.native;
      const retained = native?.rgba === incoming.data && native.width === incoming.width && native.height === incoming.height;
      if (retained ? ![0, 4, 5, 8, 12, 13, 14].includes(native.format) : pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("amplify: only 8-bit grayscale and planar YUV input is supported");
      }
      const currentFormat = retained ? native.format : 8;
      format ??= currentFormat;
      if (currentFormat !== format) throw new Error("amplify: frames must have matching pixel formats");
      if (incoming.width !== frames[0]!.width || incoming.height !== frames[0]!.height) {
        throw new Error("amplify: frames must have matching dimensions");
      }
      // The input already owns the retained frames. Index that storage directly:
      // FFmpeg fills its window, shifts once before emitting, and never drains it.
      if (index < size) continue;
      const start = index - size + 1;
      const first = frames[start]!;
      const center = frames[start + options.radius]!;
      if (!(options.planes & (format === 8 ? 1 : 7))) {
        allocated += 192;
        budget.allocateMemory(192);
        output.push({ ...center, ptsSeconds: first.ptsSeconds });
        continue;
      }
      const length = center.width * center.height;
      const samples = format === 8 ? length : center.native!.pixels.length;
      const chromaSize = (samples - length) / 2;
      allocated += samples + length * 4 + 192;
      budget.allocateMemory(samples + length * 4 + 192);
      const pixels = new Uint8Array(samples);
      for (let pixel = 0; pixel < samples; pixel++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const plane = pixel < length ? 0 : pixel < length + chromaSize ? 1 : 2;
        if (!(options.planes & (1 << plane))) {
          pixels[pixel] = center.native!.pixels[pixel]!;
          continue;
        }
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
      }
      const filtered = {
        ...center.native, width: center.width, height: center.height, format,
        colorspace: center.native?.colorspace ?? 5, fullRange: center.native?.fullRange ?? 1, pixels, rgba: center.data
      };
      signal?.throwIfAborted();
      budget.checkCpu();
      const data = scaleVideoPicture({ ...center, native: filtered }, center.width, center.height)!;
      signal?.throwIfAborted();
      budget.checkCpu();
      output.push({ ...center, ptsSeconds: first.ptsSeconds, data, native: { ...filtered, rgba: data } });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(allocated);
    throw error;
  }
}
