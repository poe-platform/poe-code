import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function tmedian(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const defaults = { radius: 1, planes: 15, percentile: 0.5 };
  const values = { ...defaults };
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  let position = 0;
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? Object.keys(values)[position++] : option.slice(0, separator).trim();
    if (separator >= 0) position = position === 0 ? 1 : 0;
    if (key !== "radius" && key !== "planes" && key !== "percentile") throw new Error(`tmedian: unsupported option ${key}`);
    const min = key === "radius" ? 1 : 0;
    const max = key === "radius" ? 127 : key === "planes" ? 15 : 1;
    const value = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "tmedian", {
      min, max, default: defaults[key]
    });
    if (!Number.isFinite(value) || value < min || value > max) throw new RangeError(`tmedian: ${key} must be between ${min} and ${max}`);
    values[key] = key === "percentile" ? Math.fround(value)
      : value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
  }
  if (!["gray", "gray8", "gray16le", "gray16be", "gbrp", "yuva444p"].includes(pixelFormat ?? "")) {
    throw new Error("tmedian: requires 8-bit or 16-bit grayscale input, GBRP, or YUVA444P");
  }
  signal?.throwIfAborted();
  budget.checkCpu();
  const { radius, planes, percentile } = values;
  const count = 2 * radius + 1;
  const rank = Math.trunc(Math.fround((count - 1) * percentile));
  const pixelWork = count * (1 + Math.ceil(Math.log2(count)));
  const wide = pixelFormat === "gray16le" || pixelFormat === "gray16be";
  const gbr = pixelFormat === "gbrp";
  const yuva = pixelFormat === "yuva444p";
  const planeCount = gbr ? 3 : yuva ? 4 : 1;
  const format = yuva ? 79 : wide ? pixelFormat === "gray16le" ? 30 : 29 : 8;
  const output: MediaVideoFrame[] = [];
  if (frames.length < count) return output;
  // Read only the rolling window in the caller-owned frames; never copy the clip's history.
  budget.allocateMemory(count * 2);
  const samples = new Uint16Array(count);
  let work = 0;
  try {
    for (let center = radius; center < frames.length - radius; center++) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      // Native tmedian assigns the oldest window frame's PTS to the filtered image.
      const frame = frames[center - radius]!;
      const { width, height } = frame;
      const area = width * height;
      const native = frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height
        ? frame.native : undefined;
      for (let slot = center - radius; slot <= center + radius; slot++) {
        const source = frames[slot]!;
        if (source.width !== width || source.height !== height) throw new Error("tmedian: frames must have matching dimensions");
        if (!gbr && (source.native ? source.native.rgba !== source.data || source.native.width !== width || source.native.height !== height ||
            source.native.format !== format || source.native.pixels.length !== area * planeCount * (wide ? 2 : 1) : wide || yuva)) {
          throw new Error("tmedian: requires retained grayscale samples or YUVA444P planes at the input depth");
        }
      }
      budget.recordFrame(width, height);
      budget.allocateMemory(area * (gbr ? 4 : yuva ? 8 : wide ? 6 : 5));
      const pixels = new Uint8Array(area * (gbr ? 4 : planeCount * (wide ? 2 : 1)));
      let data = gbr ? pixels : yuva ? frame.data : new Uint8Array(area * 4);
      for (let plane = 0; plane < planeCount; plane++) {
        const enabled = (planes & (1 << plane)) !== 0;
        for (let i = 0; i < area; i++) {
          // Include sorting work in the cooperative interval, even at maximum radius.
          if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          work += enabled ? pixelWork : 1;
          const offset = plane * area + i;
          const channel = gbr ? (plane + 1) % 3 : 0;
          for (let slot = 0; slot < (enabled ? count : 1); slot++) {
            // Disabled planes, including alpha, belong to the center frame.
            const source = frames[enabled ? center - radius + slot : center]!;
            const bytes = source.native?.pixels;
            samples[slot] = gbr ? source.data[i * 4 + channel]!
              : wide ? format === 30 ? bytes![i * 2]! | bytes![i * 2 + 1]! << 8
              : bytes![i * 2]! << 8 | bytes![i * 2 + 1]! : bytes ? bytes[offset]! : source.data[i * 4]!;
          }
          if (enabled) samples.sort();
          const value = samples[enabled ? rank : 0]!;
          if (gbr) {
            data[i * 4 + channel] = value;
            data[i * 4 + 3] = 255;
          } else if (yuva) pixels[offset] = value;
          else {
            if (wide) {
              pixels[i * 2] = format === 30 ? value & 255 : value >> 8;
              pixels[i * 2 + 1] = format === 30 ? value >> 8 : value & 255;
            } else pixels[i] = value;
            const gray = wide ? Math.min(255, (value + 128) >> 8) : value;
            data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = gray;
            data[i * 4 + 3] = 255;
          }
        }
      }
      if (gbr) {
        const filtered = { ...frame, data };
        delete filtered.native;
        output.push(filtered);
      } else {
        const filtered = { ...native, pixels, rgba: data, width, height, format,
          colorspace: native?.colorspace ?? 5, fullRange: native?.fullRange ?? 1 };
        if (yuva) {
          // The converter copies both input planes and output RGBA into its runtime.
          const scratchBytes = area * 8 + 128;
          budget.allocateMemory(scratchBytes);
          try {
            signal?.throwIfAborted(); budget.checkCpu();
            data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
            signal?.throwIfAborted(); budget.checkCpu();
          } finally { budget.releaseMemory(scratchBytes); }
        }
        output.push({ ...frame, data, native: { ...filtered, rgba: data } });
      }
    }
    return output;
  } finally {
    budget.releaseMemory(samples.byteLength);
  }
}
