import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function dedot(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { m: 3, lt: 0.079, tl: 0.079, tc: 0.058, ct: 0.019 };
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? Object.keys(options)[position++] : part.slice(0, separator).trim();
    if (key !== "m" && key !== "lt" && key !== "tl" && key !== "tc" && key !== "ct") {
      throw new Error(`dedot: unsupported option ${key}`);
    }
    const expression = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const value = parseFilterExpression(expression, "dedot", key === "m" ? { dotcrawl: 1, rainbows: 2 } : {});
    if (!expression || !Number.isFinite(value) || value < 0 || value > (key === "m" ? 3 : 1) ||
      (key === "m" && !Number.isInteger(value))) throw new Error(`dedot: invalid ${key}`);
    options[key] = value;
  }
  // Threshold options are stored as float32 before conversion to sample units.
  const lt = Math.trunc(Math.fround(Math.fround(options.lt) * 255));
  const tl = Math.trunc(Math.fround(Math.fround(options.tl) * 255));
  const tc = Math.trunc(Math.fround(Math.fround(options.tc) * 255));
  const ct = Math.trunc(Math.fround(Math.fround(options.ct) * 255));
  for (const frame of frames) {
    signal?.throwIfAborted();
    budget.checkCpu();
    const native = frame.native;
    if (!native || native.rgba !== frame.data || native.width !== frame.width || native.height !== frame.height ||
      ![5, 14].includes(native.format)) throw new Error("dedot: requires retained 8-bit YUV444P input");
    if (frame.width !== frames[0]!.width || frame.height !== frames[0]!.height || native.format !== frames[0]!.native!.format) {
      throw new Error("dedot: frames must have matching dimensions and pixel formats");
    }
  }
  const output: MediaVideoFrame[] = [];
  let work = 0;
  for (const [n, frame] of frames.entries()) {
    signal?.throwIfAborted();
    budget.checkCpu();
    if (!options.m) { output.push(frame); continue; }
    const source = frame.native!;
    const { width, height } = frame;
    const area = width * height;
    // The five-frame window repeats endpoint frames and reads only original pixels.
    const p0 = frames[Math.max(0, n - 2)]!.native!.pixels;
    const p1 = frames[Math.max(0, n - 1)]!.native!.pixels;
    const p3 = frames[Math.min(frames.length - 1, n + 1)]!.native!.pixels;
    const p4 = frames[Math.min(frames.length - 1, n + 2)]!.native!.pixels;
    budget.allocateMemory(source.pixels.length + frame.data.length);
    const pixels = new Uint8Array(source.pixels);
    for (let plane = 0; plane < 3; plane++) {
      const luma = plane === 0;
      if (!(options.m & (luma ? 1 : 2))) continue;
      const border = luma ? 1 : 0;
      const tolerance = luma ? tl : tc;
      for (let y = border; y < height - border; y++) {
        for (let x = border; x < width - border; x++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const i = plane * area + y * width + x;
          const cur = source.pixels[i]!;
          if (luma && Math.abs(source.pixels[i - width]! + source.pixels[i + width]! - 2 * cur) <= lt &&
            Math.abs(source.pixels[i - 1]! + source.pixels[i + 1]! - 2 * cur) <= lt) continue;
          if (Math.abs(cur - p0[i]!) > tolerance || Math.abs(cur - p4[i]!) > tolerance ||
            Math.abs(p1[i]! - p3[i]!) > tolerance) continue;
          const previousDifference = Math.abs(cur - p1[i]!);
          const nextDifference = Math.abs(cur - p3[i]!);
          if (!luma && (previousDifference <= ct || nextDifference <= ct)) continue;
          const neighbor = previousDifference < nextDifference ? p1[i]! : p3[i]!;
          pixels[i] = (cur + neighbor + 1) >> 1;
        }
      }
    }
    const native = { ...source, pixels };
    const data = scaleVideoPicture({ ...frame, native }, width, height)!;
    output.push({ ...frame, data, native: { ...native, rgba: data } });
  }
  return output;
}
