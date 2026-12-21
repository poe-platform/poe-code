import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

// Undecimated CDF 9/7 analysis and synthesis taps, normalized like FFmpeg.
const low = [0.6029490182363579, 0.2668641184428723, -0.07822326652898785, -0.01686411844287495, 0.02674875741080976].map(v => v * Math.SQRT2);
const high = [1.115087052456994, -0.5912717631142470, -0.05754352622849957, 0.09127176311424948, 0].map(v => v / Math.SQRT2);
const inverseLow = high.map((v, i) => i % 2 ? -v : v);
const inverseHigh = low.map((v, i) => i % 2 ? -v : v);
const dither = [
  [0, 48, 12, 60, 3, 51, 15, 63], [32, 16, 44, 28, 35, 19, 47, 31],
  [8, 56, 4, 52, 11, 59, 7, 55], [40, 24, 36, 20, 43, 27, 39, 23],
  [2, 50, 14, 62, 1, 49, 13, 61], [34, 18, 46, 30, 33, 17, 45, 29],
  [10, 58, 6, 54, 9, 57, 5, 53], [42, 26, 38, 22, 41, 25, 37, 21]
];

function mirror(index: number, length: number): number {
  const period = 2 * (length - 1);
  const folded = Math.abs(index) % period;
  return folded < length ? folded : period - folded;
}

function* decompose(source: Float32Array, a: Float32Array, b: Float32Array,
  width: number, height: number, stride: number, rowStride: number, step: number) {
  let work = 0;
  for (let y = 0; y < height; y++) for (let phase = 0; phase < step; phase++) {
    const length = Math.ceil((width - phase) / step);
    const base = y * rowStride + phase * stride;
    const increment = step * stride;
    for (let x = 0; x < length; x++) {
      if (++work % 4096 === 0) yield;
      const offset = base + x * increment;
      let l = source[offset]! * low[0]!;
      let h = source[offset]! * high[0]!;
      for (let tap = 1; tap <= 4; tap++) {
        // C adds two float samples before promoting the sum to double.
        const pair = Math.fround(source[base + mirror(x - tap, length) * increment]! +
          source[base + mirror(x + tap, length) * increment]!);
        l += low[tap]! * pair;
        h += high[tap]! * pair;
      }
      a[offset] = l;
      b[offset] = h;
    }
  }
}

function* compose(destination: Float32Array, a: Float32Array, b: Float32Array,
  width: number, height: number, stride: number, rowStride: number, step: number) {
  let work = 0;
  for (let y = 0; y < height; y++) for (let phase = 0; phase < step; phase++) {
    const length = Math.ceil((width - phase) / step);
    const base = y * rowStride + phase * stride;
    const increment = step * stride;
    for (let x = 0; x < length; x++) {
      if (++work % 4096 === 0) yield;
      const offset = base + x * increment;
      let l = a[offset]! * inverseLow[0]!;
      let h = b[offset]! * inverseHigh[0]!;
      for (let tap = 1; tap <= 4; tap++) {
        const left = base + mirror(x - tap, length) * increment;
        const right = base + mirror(x + tap, length) * increment;
        l += inverseLow[tap]! * Math.fround(a[left]! + a[right]!);
        h += inverseHigh[tap]! * Math.fround(b[left]! + b[right]!);
      }
      destination[offset] = (l + h) / 2;
    }
  }
}

function* filterPlane(source: Uint8Array, destination: Uint8Array, offset: number,
  width: number, height: number, strength: number, levels: Float32Array[][],
  samples: Float32Array, a: Float32Array, b: Float32Array) {
  const size = width * height;
  for (let i = 0; i < size; i++) {
    if (i % 4096 === 0) yield;
    samples[i] = source[offset + i]!;
  }
  for (const [level, planes] of levels.entries()) {
    const step = 2 ** level;
    yield* decompose(level === 0 ? samples : levels[level - 1]![0]!, a, b, width, height, 1, width, step);
    yield* decompose(a, planes[0]!, planes[1]!, height, width, width, 1, step);
    yield* decompose(b, planes[2]!, planes[3]!, height, width, width, 1, step);
    for (let plane = 1; plane < 4; plane++) {
      const values = planes[plane]!;
      for (let i = 0; i < size; i++) {
        if (i % 4096 === 0) yield;
        const value = values[i]!;
        values[i] = value > strength ? value - strength : value < -strength ? value + strength : 0;
      }
    }
  }
  for (let level = levels.length - 1; level >= 0; level--) {
    const planes = levels[level]!, step = 2 ** level;
    yield* compose(a, planes[0]!, planes[1]!, height, width, width, 1, step);
    yield* compose(b, planes[2]!, planes[3]!, height, width, width, 1, step);
    yield* compose(level === 0 ? samples : levels[level - 1]![0]!, a, b, width, height, 1, width, step);
  }
  for (let i = 0; i < size; i++) {
    if (i % 4096 === 0) yield;
    const value = Math.trunc(samples[i]! + dither[(i % width) & 7]![Math.floor(i / width) & 7]! / 64 + 1 / 128);
    destination[offset + i] = Math.max(0, Math.min(255, value));
  }
}

export async function owdenoise(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { depth: 8, luma_strength: 1, chroma_strength: 1 };
  const keys = Object.keys(options);
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    let key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    if (key === "ls") key = "luma_strength";
    if (key === "cs") key = "chroma_strength";
    if (key !== "depth" && key !== "luma_strength" && key !== "chroma_strength") throw new Error(`owdenoise: unsupported option ${key}`);
    if (separator >= 0) position = keys.indexOf(key) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const min = key === "depth" ? 8 : 0, max = key === "depth" ? 16 : 1000;
    const value = parseFilterExpression(text, "owdenoise", { min, max, default: options[key] });
    if (!text || !Number.isFinite(value) || value < min || value > max) throw new Error(`owdenoise: invalid ${key}`);
    options[key] = key === "depth" ? Math.round(value) : value;
  }
  const first = frames[0];
  if (!first) return frames;
  const { width, height } = first;
  const size = width * height;
  const depth = Math.min(options.depth, Math.floor(Math.log2(Math.min(width, height))));
  const gray = first.native?.format === 8;
  const active = options.luma_strength > 0 || (!gray && options.chroma_strength > 0);
  const scratch = active ? (3 + 4 * depth) * size * Float32Array.BYTES_PER_ELEMENT : 0;
  let outputBytes = 0;
  signal?.throwIfAborted(); budget.checkCpu();
  try {
    budget.allocateMemory(scratch);
    const samples = new Float32Array(active ? size : 0);
    const a = new Float32Array(active ? size : 0), b = new Float32Array(active ? size : 0);
    const levels = Array.from({ length: active ? depth : 0 }, () => Array.from({ length: 4 }, () => new Float32Array(size)));
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const native = frame.native;
      if (frame.width !== width || frame.height !== height) throw new Error("owdenoise: frames must have matching dimensions");
      if (!native || native.rgba !== frame.data || native.width !== width || native.height !== height ||
        native.format !== (gray ? 8 : 5) || native.pixels.length !== size * (gray ? 1 : 3)) {
        throw new Error("owdenoise: requires retained 8-bit grayscale or YUV444P input");
      }
      if (!active && !gray) { output.push(frame); continue; }
      const bytes = size * (gray ? 5 : 7);
      outputBytes += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(native.pixels.length);
      for (let offset = 0; offset < pixels.length; offset += 65536) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        if (gray) {
          // Native negotiates limited-range YUV even with ls=0. Chroma is neutral.
          for (let i = offset; i < Math.min(pixels.length, offset + 65536); i++) {
            pixels[i] = Math.round(16 + native.pixels[i]! * 219 / 255);
          }
        } else pixels.set(native.pixels.subarray(offset, offset + 65536), offset);
      }
      for (let plane = 0; plane < (gray ? 1 : 3); plane++) {
        const strength = plane === 0 ? options.luma_strength : options.chroma_strength;
        if (strength === 0) continue;
        for (const ignored of filterPlane(gray ? pixels : native.pixels, pixels, plane * size, width, height, strength, levels, samples, a, b)) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
      }
      const filtered = { ...native, pixels };
      let data: Uint8Array;
      if (gray) {
        data = new Uint8Array(size * 4);
        for (let i = 0; i < size; i++) {
          if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const value = Math.max(0, Math.min(255, Math.round((pixels[i]! - 16) * 255 / 219)));
          pixels[i] = value;
          data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = value;
          data[i * 4 + 3] = 255;
        }
      } else data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
      output.push({ ...frame, data, native: { ...filtered, rgba: data } });
    }
    outputBytes = 0;
    return output;
  } finally {
    budget.releaseMemory(scratch + outputBytes);
  }
}
