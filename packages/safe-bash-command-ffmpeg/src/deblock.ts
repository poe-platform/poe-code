import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function deblock(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { filter: 1, block: 8, alpha: 0.098, beta: 0.05, gamma: 0.05, delta: 0.05, planes: 15 };
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? Object.keys(options)[position++] : part.slice(0, separator).trim();
    if (key !== "filter" && key !== "block" && key !== "alpha" && key !== "beta" &&
      key !== "gamma" && key !== "delta" && key !== "planes") {
      throw new Error(`deblock: unsupported option ${key}`);
    }
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const value = parseFilterExpression(text, "deblock", { weak: 0, strong: 1 });
    const integer = key === "filter" || key === "block" || key === "planes";
    if (!text || !Number.isFinite(value) || (integer && !Number.isInteger(value)) ||
      value < (key === "block" ? 4 : 0) || value > (key === "block" ? 512 : key === "planes" ? 15 : 1)) {
      throw new Error(`deblock: invalid ${key}`);
    }
    options[key] = value;
  }
  // FFmpeg stores thresholds as floats before converting them to integer samples.
  const alpha = Math.trunc(Math.fround(Math.fround(options.alpha) * 255));
  const beta = Math.trunc(Math.fround(Math.fround(options.beta) * 255));
  const gamma = Math.trunc(Math.fround(Math.fround(options.gamma) * 255));
  const delta = Math.trunc(Math.fround(Math.fround(options.delta) * 255));
  const strong = options.filter === 1;
  const output: MediaVideoFrame[] = [];
  let work = 0;
  for (const frame of frames) {
    signal?.throwIfAborted();
    budget.checkCpu();
    const source = frame.native;
    if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
      ![5, 14].includes(source.format)) {
      throw new Error("deblock: requires retained 8-bit YUV444P input");
    }
    if (!(options.planes & 7) || !alpha || !beta || !gamma || (strong && !delta)) { output.push(frame); continue; }
    budget.allocateMemory(source.pixels.length + frame.data.length);
    const pixels = new Uint8Array(source.pixels);
    const { width, height } = frame;
    const smooth = (index: number, stride: number): boolean => {
      const a = pixels[index - 2 * stride]!;
      const b = pixels[index - stride]!;
      const c = pixels[index]!;
      const d = pixels[index + stride]!;
      const difference = c - b;
      if (Math.abs(difference) >= alpha || Math.abs(b - a) >= beta) return false;
      if (strong) {
        const e = pixels[index - 3 * stride]!;
        const f = pixels[index + 2 * stride]!;
        if (Math.abs(d - f) >= gamma || Math.abs(c - d) >= delta) return false;
        const outer = Math.trunc(difference / 8);
        const middle = Math.trunc(difference / 4);
        const inner = Math.trunc(difference / 2);
        pixels[index - 3 * stride] = Math.max(0, Math.min(255, e + outer));
        pixels[index - 2 * stride] = Math.max(0, Math.min(255, a + middle));
        pixels[index - stride] = Math.max(0, Math.min(255, b + inner));
        pixels[index] = Math.max(0, Math.min(255, c - inner));
        pixels[index + stride] = Math.max(0, Math.min(255, d - middle));
        pixels[index + 2 * stride] = Math.max(0, Math.min(255, f - outer));
        return true;
      }
      if (Math.abs(c - d) >= gamma) return false;
      const outer = Math.trunc(difference / 8);
      const inner = Math.trunc(difference / 2);
      pixels[index - 2 * stride] = Math.max(0, Math.min(255, a + outer));
      pixels[index - stride] = Math.max(0, Math.min(255, b + inner));
      pixels[index] = Math.max(0, Math.min(255, c - inner));
      pixels[index + stride] = Math.max(0, Math.min(255, d - outer));
      return true;
    };
    for (let plane = 0; plane < 3; plane++) {
      if (!(options.planes & (1 << plane))) continue;
      const offset = plane * width * height;
      for (let top = 0; top < height; top += options.block) {
        for (let left = 0; left < width; left += options.block) {
          // The final block row has vertical filtering only, as in FFmpeg.
          if (top > 0 && top < height - options.block) {
            for (let x = left; x < Math.min(left + options.block, width); x++) {
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              smooth(offset + top * width + x, width);
            }
          }
          if (left === 0 || left + (strong ? 2 : 1) >= width) continue;
          for (let y = top; y < Math.min(top + options.block, height); y++) {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            // FFmpeg's vertical kernel stops advancing after a rejected edge sample.
            if (!smooth(offset + y * width + left, 1)) break;
          }
        }
      }
    }
    const native = { ...source, pixels };
    const data = scaleVideoPicture({ ...frame, native }, width, height)!;
    output.push({ ...frame, data, native: { ...native, rgba: data } });
  }
  return output;
}
