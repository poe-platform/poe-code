import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function tmedian(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let radius = 1;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const [position, option] of options.entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 && position === 0 ? "radius" : option.slice(0, separator).trim();
    if (key !== "radius") throw new Error(`tmedian: unsupported option ${key}`);
    const value = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "tmedian", {
      min: 1, max: 127, default: 1
    });
    if (!Number.isFinite(value) || value < 1 || value > 127) throw new RangeError("tmedian: radius must be between 1 and 127");
    radius = value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
  }
  if (!["gray", "gray8", "gray16le", "gray16be"].includes(pixelFormat ?? "")) {
    throw new Error("tmedian: requires 8-bit or 16-bit grayscale input");
  }
  signal?.throwIfAborted();
  budget.checkCpu();
  const count = 2 * radius + 1;
  const pixelWork = count * (1 + Math.ceil(Math.log2(count)));
  const wide = pixelFormat === "gray16le" || pixelFormat === "gray16be";
  const format = wide ? pixelFormat === "gray16le" ? 30 : 29 : 8;
  const output: MediaVideoFrame[] = [];
  if (frames.length < count) return output;
  budget.allocateMemory(count * 2);
  const samples = new Uint16Array(count);
  let work = 0;
  try {
    for (let center = radius; center < frames.length - radius; center++) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      // Native tmedian assigns the oldest window frame's PTS to the median image.
      const frame = frames[center - radius]!;
      const { width, height } = frame;
      const native = frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height
        ? frame.native : undefined;
      for (let slot = center - radius; slot <= center + radius; slot++) {
        const source = frames[slot]!;
        if (source.width !== width || source.height !== height) throw new Error("tmedian: frames must have matching dimensions");
        if (source.native ? source.native.rgba !== source.data || source.native.width !== width || source.native.height !== height ||
            source.native.format !== format || source.native.pixels.length !== width * height * (wide ? 2 : 1) : wide) {
          throw new Error("tmedian: requires retained grayscale samples at the input depth");
        }
      }
      budget.recordFrame(width, height);
      budget.allocateMemory(width * height * (wide ? 6 : 5));
      const pixels = new Uint8Array(width * height * (wide ? 2 : 1));
      const data = new Uint8Array(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        // Include sorting work in the cooperative interval, even at maximum radius.
        if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        work += pixelWork;
        for (let slot = 0; slot < count; slot++) {
          const source = frames[center - radius + slot]!;
          const bytes = source.native?.pixels;
          samples[slot] = wide ? format === 30 ? bytes![i * 2]! | bytes![i * 2 + 1]! << 8
            : bytes![i * 2]! << 8 | bytes![i * 2 + 1]! : bytes ? bytes[i]! : source.data[i * 4]!;
        }
        samples.sort();
        const value = samples[radius]!;
        if (wide) {
          pixels[i * 2] = format === 30 ? value & 255 : value >> 8;
          pixels[i * 2 + 1] = format === 30 ? value >> 8 : value & 255;
        } else pixels[i] = value;
        const gray = wide ? Math.min(255, (value + 128) >> 8) : value;
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = gray;
        data[i * 4 + 3] = 255;
      }
      output.push({ ...frame, data, native: {
        ...native, pixels, rgba: data, width, height, format, colorspace: native?.colorspace ?? 5, fullRange: native?.fullRange ?? 1
      } });
    }
    return output;
  } finally {
    budget.releaseMemory(samples.byteLength);
  }
}
