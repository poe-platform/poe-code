import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function yaepblur(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { radius: 3, planes: 1, sigma: 128 };
  const keys = ["radius", "r", "planes", "p", "sigma", "s"] as const;
  let position = 0, enable: string | undefined;
  if (argument.endsWith(":")) argument = argument.slice(0, -1);
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const name = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (name === "enable") { enable = text; continue; }
    const key = name === "r" ? "radius" : name === "p" ? "planes" : name === "s" ? "sigma" : name;
    if (key !== "radius" && key !== "planes" && key !== "sigma") throw new Error(`yaepblur: unsupported option ${name}`);
    if (separator >= 0) position = keys.indexOf(name as typeof keys[number]) + 1;
    const min = key === "sigma" ? 1 : 0, max = key === "planes" ? 15 : 2147483647;
    const value = parseFilterExpression(text, "yaepblur", {
      min, max, default: key === "radius" ? 3 : key === "planes" ? 1 : 128,
      PI: Math.PI, E: Math.E, PHI: (1 + Math.sqrt(5)) / 2
    });
    if (!text || !Number.isFinite(value) || value < min || value > max) throw new RangeError(`yaepblur: invalid ${key}`);
    const lower = Math.floor(value);
    options[key] = value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
  }

  const output: MediaVideoFrame[] = [];
  const registers = new Float64Array(10);
  let retainedBytes = 0, work = 0;
  try {
    for (const [n, frame] of frames.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (!options.planes || !options.radius || (enable !== undefined && !(Math.abs(parseFilterExpression(enable, "yaepblur enable", {
        n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN, NAN: NaN, INF: Infinity
      }, undefined, registers)) >= 0.5))) {
        output.push(frame);
        continue;
      }
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        [0, 4, 5, 8, 12, 13, 14, 33, 79].includes(source.format) ? source : undefined;
      const gray = native ? native.format === 8 : pixelFormat === "gray" || pixelFormat === "gray8";
      if (!native && !gray) throw new Error("yaepblur: requires 8-bit grayscale or retained planar YUV input");
      const planeCount = gray ? 1 : native && [33, 79].includes(native.format) ? 4 : 3;
      if (!(options.planes & ((1 << planeCount) - 1))) { output.push(frame); continue; }
      const hsub = native && [0, 4, 12, 13, 33].includes(native.format) ? 2 : 1;
      const vsub = native && [0, 12, 33].includes(native.format) ? 2 : 1;
      const radius = Math.min(options.radius, Math.ceil(Math.min(frame.width, frame.height) / 2));
      const input = native?.pixels ?? frame.data;
      const outputBytes = input.length + (native ? frame.data.length : 0);
      const scratchBytes = frame.width * 2 * Float64Array.BYTES_PER_ELEMENT;
      budget.recordFrame(frame.width, frame.height);
      retainedBytes += outputBytes;
      try {
        budget.allocateMemory(outputBytes + scratchBytes);
        const pixels = new Uint8Array(input.length);
        const columns = new Float64Array(frame.width), squares = new Float64Array(frame.width);
        for (let start = 0; start < input.length; start += 16384) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          pixels.set(input.subarray(start, start + 16384), start);
        }
        let offset = 0;
        for (let plane = 0; plane < planeCount; plane++) {
          const chroma = plane === 1 || plane === 2;
          const width = Math.ceil(frame.width / (chroma ? hsub : 1));
          const height = Math.ceil(frame.height / (chroma ? vsub : 1));
          const start = offset, stride = native ? 1 : 4;
          offset += width * height;
          if (!(options.planes & (1 << plane))) continue;
          // Sliding column moments keep scratch O(width) and work O(width * height).
          for (let x = 0; x < width; x++) {
            columns[x] = squares[x] = 0;
            for (let y = 0; y <= Math.min(radius, height - 1); y++) {
              const value = input[start + (y * width + x) * stride]!;
              columns[x]! += value;
              squares[x]! += value * value;
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            }
          }
          for (let y = 0; y < height; y++) {
            let sum = 0, sumSquares = 0;
            for (let x = 0; x <= Math.min(radius, width - 1); x++) {
              sum += columns[x]!;
              sumSquares += squares[x]!;
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            }
            const rows = Math.min(height - 1, y + radius) - Math.max(0, y - radius) + 1;
            for (let x = 0; x < width; x++) {
              const count = rows * (Math.min(width - 1, x + radius) - Math.max(0, x - radius) + 1);
              const mean = Math.floor(sum / count);
              // Large windows can exceed exact Number multiplication even for 8-bit pixels.
              const squaredMean = Number.isSafeInteger(sum * sum) ? Math.floor(sum * sum / count)
                : Number(BigInt(sum) * BigInt(sum) / BigInt(count));
              const variance = Math.floor((sumSquares - squaredMean) / count);
              const index = start + (y * width + x) * stride;
              const value = Math.floor((options.sigma * mean + variance * input[index]!) / (options.sigma + variance));
              pixels[index] = value;
              if (!native) pixels[index + 1] = pixels[index + 2] = value;
              if (x >= radius) { sum -= columns[x - radius]!; sumSquares -= squares[x - radius]!; }
              if (x + radius + 1 < width) { sum += columns[x + radius + 1]!; sumSquares += squares[x + radius + 1]!; }
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            }
            if (y + 1 === height) continue;
            for (let x = 0; x < width; x++) {
              if (y >= radius) {
                const value = input[start + ((y - radius) * width + x) * stride]!;
                columns[x]! -= value; squares[x]! -= value * value;
              }
              if (y + radius + 1 < height) {
                const value = input[start + ((y + radius + 1) * width + x) * stride]!;
                columns[x]! += value; squares[x]! += value * value;
              }
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            }
          }
        }
        if (native) {
          const filtered = { ...native, pixels };
          const data = scaleVideoPicture({ ...frame, native: filtered }, frame.width, frame.height)!;
          output.push({ ...frame, data, native: { ...filtered, rgba: data } });
        } else {
          const filtered = { ...frame, data: pixels };
          delete filtered.native;
          output.push(filtered);
        }
      } finally { budget.releaseMemory(scratchBytes); }
    }
    retainedBytes = 0;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
