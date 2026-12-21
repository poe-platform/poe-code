import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { fdct8, fdct16, idct8, idct16 } from "./dctdnoiz-transform.js";
import { compileFilterExpressionSteps, type FilterExpression } from "./filter-expression-syntax.js";
import { parseFilterExpression, parseFilterExpressionSteps } from "./filter-expression.js";

const f = Math.fround;
const color = [f(1 / Math.sqrt(3)), f(1 / Math.sqrt(2)), f(1 / Math.sqrt(6))];

export async function dctdnoiz(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { sigma: 0, overlap: -1, n: 3 };
  const keys = ["sigma", "s", "overlap", "expr", "e", "n"];
  let expression: string | undefined;
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    let key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    if (separator >= 0) position = keys.indexOf(key!) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "expr" || key === "e") {
      if (!text) throw new Error("dctdnoiz: empty coefficient expression");
      expression = text;
      continue;
    }
    if (key === "s") key = "sigma";
    if (key !== "sigma" && key !== "overlap" && key !== "n") throw new Error(`dctdnoiz: unsupported option ${key}`);
    const min = key === "n" ? 3 : key === "overlap" ? -1 : 0;
    const max = key === "n" ? 4 : key === "overlap" ? 15 : 999;
    const value = parseFilterExpression(text, "dctdnoiz", { min, max, default: options[key] });
    if (!text || !Number.isFinite(value) || value < min || value > max) throw new Error(`dctdnoiz: invalid ${key}`);
    options[key] = key === "sigma" ? f(value) : Math.round(value);
  }
  const block = 2 ** options.n;
  const overlap = options.overlap === -1 ? block - 1 : options.overlap;
  if (overlap >= block) throw new Error("dctdnoiz: overlap must be smaller than the block");
  const step = block - overlap, threshold = Math.trunc(f(options.sigma * 3));
  const first = frames[0];
  if (!first) return frames;
  const { width, height } = first;
  const w = width - (width - block) % step, h = height - (height - block) % step;
  if (width < block || h < 2 * (block - 1)) throw new Error("dctdnoiz: frame is too small for the block");
  const size = w * h, scratch = size * 6 * 4 + block * block * 8 + (expression?.length ?? 0) * 256;
  signal?.throwIfAborted(); budget.checkCpu();
  let outputBytes = 0;
  try {
    budget.allocateMemory(scratch);
    let compiled: FilterExpression | undefined;
    if (expression !== undefined) {
      const compilation = compileFilterExpressionSteps(expression, "dctdnoiz");
      let result = compilation.next();
      while (!result.done) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        result = compilation.next();
      }
      compiled = result.value;
    }
    const source = new Float32Array(size), sums = new Float32Array(size), weights = new Float32Array(size);
    const channels = Array.from({ length: 3 }, () => new Float32Array(size));
    const a = new Float32Array(block * block), b = new Float32Array(block * block);
    const forward = block === 8 ? fdct8 : fdct16, inverse = block === 8 ? idct8 : idct16;
    for (let y = 0; y < h; y++) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const rows = Math.floor(Math.min(y, h - block) / step) - Math.max(0, Math.ceil((y - block + 1) / step)) + 1;
      for (let x = 0; x < w; x++) {
          if (x > 0 && x % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const columns = Math.floor(Math.min(x, w - block) / step) - Math.max(0, Math.ceil((x - block + 1) / step)) + 1;
        weights[y * w + x] = 1 / (rows * columns);
      }
    }
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (frame.width !== width || frame.height !== height || frame.data.length !== width * height * 4) {
        throw new Error("dctdnoiz: frames must have matching RGBA dimensions");
      }
      const bytes = width * height * 4;
      outputBytes += bytes; budget.allocateMemory(bytes);
      const data = new Uint8Array(bytes);
      for (let offset = 0; offset < bytes; offset += 65536) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        data.set(frame.data.subarray(offset, offset + 65536), offset);
      }
      for (let plane = 0; plane < 3; plane++) {
        for (let y = 0; y < h; y++) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          for (let x = 0; x < w; x++) {
            if (x > 0 && x % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const offset = (y * width + x) * 4;
            const r = frame.data[offset]!, g = frame.data[offset + 1]!, blue = frame.data[offset + 2]!;
            source[y * w + x] = plane === 0 ? f(f(f(r * color[0]!) + f(g * color[0]!)) + f(blue * color[0]!)) :
              plane === 1 ? f(f(r * color[1]!) - f(blue * color[1]!)) :
                f(f(f(r * color[2]!) - f(g * 2 * color[2]!)) + f(blue * color[2]!));
          }
        }
        for (let offset = 0; offset < size; offset += 16384) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          sums.fill(0, offset, Math.min(offset + 16384, size));
        }
        for (let y = 0; y <= h - block; y += step) for (let x = 0; x <= w - block; x += step) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          forward(source, a, y * w + x, 0, 1, w, 1, block);
          forward(a, b, 0, 0, block, 1, block, 1);
          for (let i = 0; i < b.length; i++) {
            if (compiled) {
              const evaluation = parseFilterExpressionSteps(compiled, "dctdnoiz", { c: Math.abs(b[i]!) });
              let result = evaluation.next();
              while (!result.done) {
                await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
                result = evaluation.next();
              }
              if (!Number.isFinite(result.value)) throw new Error("dctdnoiz: invalid coefficient factor");
              b[i] = b[i]! * result.value;
            } else if (Math.abs(b[i]!) < threshold) b[i] = 0;
          }
          inverse(b, a, 0, 0, 1, block, 1, block, false);
          inverse(a, sums, 0, y * w + x, block, 1, w, 1, true);
        }
        for (let y = 0; y < h; y++) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          for (let x = 0; x < w; x++) {
            if (x > 0 && x % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const i = y * w + x;
            channels[plane]![i] = sums[i]! * weights[i]!;
          }
        }
      }
      for (let y = 0; y < h; y++) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        for (let x = 0; x < w; x++) {
          if (x > 0 && x % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const i = y * w + x, offset = (y * width + x) * 4;
          const l = f(channels[0]![i]! * color[0]!), u = f(channels[1]![i]! * color[1]!), v = f(channels[2]![i]! * color[2]!);
          data[offset] = Math.max(0, Math.min(255, Math.trunc(f(f(l + u) + v))));
          data[offset + 1] = Math.max(0, Math.min(255, Math.trunc(f(l - f(channels[2]![i]! * 2 * color[2]!)))));
          data[offset + 2] = Math.max(0, Math.min(255, Math.trunc(f(f(l - u) + v))));
        }
      }
      const { native: ignored, ...metadata } = frame;
      output.push({ ...metadata, data });
    }
    outputBytes = 0;
    return output;
  } finally {
    budget.releaseMemory(scratch + outputBytes);
  }
}
