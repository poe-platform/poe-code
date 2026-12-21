import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { parseFilterBoolean } from "./filter-boolean.js";

export function createIl(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  let mode = 0;
  let swap = false;
  let position = 0;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? ["luma_mode"][position++] : option.slice(0, separator);
    if (key === "ls" || key === "luma_swap") {
      swap = parseFilterBoolean(option.slice(separator + 1), "il: invalid luma_swap");
      continue;
    }
    if (key !== "l" && key !== "luma_mode") throw new Error(`il: unsupported option ${key}`);
    const value = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "il", {
      none: 0, interleave: 1, i: 1, deinterleave: 2, d: 2, min: 0, max: 2, default: 0
    });
    if (!Number.isFinite(value) || value < 0 || value > 2) throw new Error("il: luma_mode must be none, interleave or deinterleave");
    // Round integer AVOptions to nearest even within the 0..2 mode range.
    mode = value === 0.5 ? 0 : Math.round(value);
  }
  if (!["gray", "gray8", "gray16le", "gray16be", "yuva420p", "yuva444p"].includes(pixelFormat ?? "")) {
    throw new Error("il: requires 8-bit or 16-bit grayscale input or 8-bit planar YUVA");
  }
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    if (mode === 0 && !swap) return frame;
    const { width, height } = frame;
    if (height % 2 !== 0) throw new Error("il: requires an even height");
    const native = frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height &&
      [8, 29, 30, 33, 79].includes(frame.native.format) ? frame.native : undefined;
    if (!native && (pixelFormat === "gray16le" || pixelFormat === "gray16be")) {
      throw new Error("il: requires retained 16-bit grayscale samples");
    }
    if (!native && (pixelFormat === "yuva420p" || pixelFormat === "yuva444p")) {
      throw new Error("il: requires retained planar YUVA samples");
    }
    const color = native?.format === 33 || native?.format === 79;
    budget.recordFrame(width, height);
    budget.allocateMemory(frame.data.byteLength + (native?.pixels.byteLength ?? 0));
    const data = color ? undefined : new Uint8Array(frame.data.length);
    const pixels = native ? new Uint8Array(native.pixels.length) : undefined;
    const sampleBytes = native?.format === 29 || native?.format === 30 ? 2 : 1;
    for (let target = 0; target < width * height;) {
      if (target % 4096 === 0) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
      }
      const y = Math.floor(target / width);
      const x = target % width;
      const field = swap ? 1 : 0;
      const sourceRow = mode === 0 ? y ^ field
        : mode === 2 ? (y % (height / 2)) * 2 + (Math.floor(y / (height / 2)) + field) % 2
        : Math.floor(y / 2) + ((y + field) % 2) * (height / 2);
      const count = Math.min(width - x, 4096 - target % 4096);
      const source = sourceRow * width + x;
      data?.set(frame.data.subarray(source * 4, (source + count) * 4), target * 4);
      if (native && pixels) {
        pixels.set(native.pixels.subarray(source * sampleBytes, (source + count) * sampleBytes), target * sampleBytes);
      }
      target += count;
    }
    if (color && native && pixels) {
      // The other planes retain their own row order, including full-resolution alpha.
      for (let offset = width * height; offset < pixels.length; offset += 65536) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
        pixels.set(native.pixels.subarray(offset, Math.min(offset + 65536, pixels.length)), offset);
      }
      const reordered = { ...native, pixels };
      const rgba = scaleVideoPicture({ ...frame, native: reordered }, width, height)!;
      signal?.throwIfAborted();
      budget.checkCpu();
      return { ...frame, data: rgba, native: { ...reordered, rgba } };
    }
    if (native && pixels) return { ...frame, data: data!, native: { ...native, pixels, rgba: data! } };
    const { native: ignoredNative, ...output } = frame;
    return { ...output, data: data! };
  };
}
