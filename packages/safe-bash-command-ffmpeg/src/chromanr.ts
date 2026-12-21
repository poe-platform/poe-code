import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function chromanr(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const defaults = { thres: 30, sizew: 5, sizeh: 5, stepw: 1, steph: 1, threy: 200, threu: 200, threv: 200, distance: 0 };
  const options = { ...defaults };
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const name = separator < 0 ? Object.keys(defaults)[position++] : part.slice(0, separator).trim();
    if (!name || !Object.hasOwn(defaults, name)) throw new Error(`chromanr: unsupported option ${name}`);
    const key = name as keyof typeof defaults;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const threshold = key.startsWith("thre");
    const min = key === "distance" ? 0 : 1;
    const max = threshold ? 200 : key.startsWith("size") ? 100 : key.startsWith("step") ? 50 : 1;
    const value = parseFilterExpression(text, "chromanr", {
      min, max, default: defaults[key], ...(key === "distance" ? { manhattan: 0, euclidean: 1 } : {})
    });
    if (!text || !Number.isFinite(value) || value < min || value > max) throw new Error(`chromanr: invalid ${key}`);
    // Thresholds are floats converted to integer sample distances; integer options round to even.
    options[key] = threshold ? Math.trunc(Math.fround(value))
      : value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
  }
  const perPlane = options.threy < 200 || options.threu < 200 || options.threv < 200;
  const output: MediaVideoFrame[] = [];
  let work = 0;
  for (const frame of frames) {
    signal?.throwIfAborted();
    budget.checkCpu();
    const source = frame.native;
    if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
      ![5, 14, 79].includes(source.format)) {
      throw new Error("chromanr: requires retained 8-bit YUV444P or YUVA444P input");
    }
    const { width, height } = frame;
    const planeSize = width * height;
    // Only the retained planes and their RGBA view are allocated; no patch-sized scratch buffers.
    budget.allocateMemory(source.pixels.length + frame.data.length);
    const pixels = new Uint8Array(source.pixels.length);
    for (let start = 0; start < pixels.length; start += 65536) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      pixels.set(source.pixels.subarray(start, start + 65536), start);
    }
    for (let y = 0; y < height; y++) {
      const top = Math.max(0, y - options.sizeh);
      const bottom = Math.min(height - 1, y + options.sizeh);
      for (let x = 0; x < width; x++) {
        const center = y * width + x;
        const centerY = source.pixels[center]!;
        const centerU = source.pixels[planeSize + center]!;
        const centerV = source.pixels[2 * planeSize + center]!;
        let sumU = centerU, sumV = centerV, count = 1;
        const left = Math.max(0, x - options.sizew);
        const right = Math.min(width - 1, x + options.sizew);
        for (let row = top; row <= bottom; row += options.steph) {
          for (let column = left; column <= right; column += options.stepw) {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const neighbor = row * width + column;
            const u = source.pixels[planeSize + neighbor]!;
            const v = source.pixels[2 * planeSize + neighbor]!;
            const dy = Math.abs(centerY - source.pixels[neighbor]!);
            const du = Math.abs(centerU - u);
            const dv = Math.abs(centerV - v);
            const distance = options.distance === 0 ? dy + du + dv : Math.fround(Math.sqrt(dy * dy + du * du + dv * dv));
            if (distance < options.thres && (!perPlane || dy < options.threy && du < options.threu && dv < options.threv)) {
              // The center is counted again when the clipped sampling grid visits it.
              sumU += u; sumV += v; count++;
            }
          }
        }
        pixels[planeSize + center] = Math.floor((sumU + (count >> 1)) / count);
        pixels[2 * planeSize + center] = Math.floor((sumV + (count >> 1)) / count);
      }
    }
    const native = { ...source, pixels };
    const data = scaleVideoPicture({ ...frame, native }, width, height)!;
    output.push({ ...frame, data, native: { ...native, rgba: data } });
  }
  return output;
}
