import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

// CDF 9/7 wavelet taps. Keep single-precision arithmetic, including each sum.
const analysis = [
  [0.037828455506995, -0.023849465019380, -0.110624404418423, 0.377402855612654, 0.852698679009403,
    0.377402855612654, -0.110624404418423, -0.023849465019380, 0.037828455506995],
  [-0.064538882628938, 0.040689417609558, 0.418092273222212, -0.788485616405664,
    0.418092273222212, 0.040689417609558, -0.064538882628938]
].map(taps => taps.map(Math.fround));
const synthesis = [
  [-0.064538882628938, -0.040689417609558, 0.418092273222212, 0.788485616405664,
    0.418092273222212, -0.040689417609558, -0.064538882628938],
  [-0.037828455506995, -0.023849465019380, 0.110624404418423, 0.377402855612654, -0.852698679009403,
    0.377402855612654, 0.110624404418423, -0.023849465019380, -0.037828455506995]
].map(taps => taps.map(Math.fround));

function reflect(index: number, size: number, leftDuplicate: boolean, rightDuplicate: boolean) {
  if (size === 1) return 0;
  while (index < 0 || index >= size) {
    if (index < 0) index = -index - Number(leftDuplicate);
    if (index >= size) index = 2 * size - 2 + Number(rightDuplicate) - index;
  }
  return index;
}

function* transform(block: Float32Array, offset: number, stride: number, size: number,
  line: Float32Array, inverse: boolean) {
  const lowSize = Math.ceil(size / 2);
  if (!inverse) {
    for (let band = 0; band < 2; band++) {
      const taps = analysis[band]!, count = band ? Math.floor(size / 2) : lowSize;
      for (let i = 0; i < count; i++) {
        if (i % 128 === 0) yield;
        let sum = 0;
        for (let k = 0; k < taps.length; k++) {
          const index = reflect(2 * i + band + k - Math.floor(taps.length / 2), size, false, false);
          sum = Math.fround(sum + Math.fround(block[offset + index * stride]! * taps[k]!));
        }
        line[band * lowSize + i] = sum;
      }
    }
  } else {
    line.fill(0, 0, size);
    for (let band = 0; band < 2; band++) {
      const taps = synthesis[band]!, count = band ? Math.floor(size / 2) : lowSize;
      for (let i = band ? -2 : -1; i <= Math.floor(size / 2) + 1; i++) {
        if ((i + 2) % 128 === 0) yield;
        const index = reflect(i, count, band === 1, band === 0 ? size % 2 === 0 : size % 2 === 1);
        const sample = block[offset + (band * lowSize + index) * stride]!;
        for (let k = 0; k < taps.length; k++) {
          const target = 2 * i - 3 + k;
          if (target >= 0 && target < size) line[target] = Math.fround(line[target]! + Math.fround(sample * taps[k]!));
        }
      }
    }
  }
  for (let i = 0; i < size; i++) {
    if (i % 4096 === 0) yield;
    block[offset + i * stride] = line[i]!;
  }
}

function* shrink(block: Float32Array, offset: number, width: number, height: number, stride: number,
  threshold: number, percent: number, method: number, bayes: boolean) {
  if (bayes) {
    let mean = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if ((y * width + x) % 4096 === 0) yield;
      const value = block[offset + y * stride + x]!;
      mean = Math.fround(mean + Math.fround(value * value));
    }
    mean = Math.fround(mean / (width * height));
    const deviation = Math.fround(Math.sqrt(Math.fround(mean - threshold)));
    threshold = Math.fround(Math.fround(threshold * threshold) / (deviation > 2 ** -23 ? deviation : 2 ** -23));
  }
  const fraction = Math.fround(percent * Math.fround(0.01));
  const retained = Math.fround(1 - fraction);
  const shift = Math.fround(Math.fround(threshold * Math.fround(0.01)) * percent);
  const squared = Math.fround(Math.fround(threshold * threshold) * fraction);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if ((y * width + x) % 4096 === 0) yield;
    const index = offset + y * stride + x, value = block[index]!, magnitude = Math.abs(value);
    if (magnitude <= threshold) block[index] = value * retained;
    else if (method === 1) block[index] = Math.sign(value) * Math.fround(magnitude - shift);
    else if (method === 2) {
      const square = Math.fround(magnitude * magnitude);
      block[index] = value * Math.fround(Math.fround(square - squared) / square);
    }
  }
}

function* filterPlane(pixels: Uint8Array, offset: number, width: number, height: number,
  block: Float32Array, line: Float32Array, options: ReturnType<typeof parseOptions>) {
  const levels: [number, number][] = [];
  const steps = Math.min(options.nsteps, 13, Math.max(0, Math.ceil(Math.log2(Math.min(width, height))) - 2));
  for (let i = 0; i < width * height; i++) {
    if (i % 4096 === 0) yield;
    block[i] = pixels[offset + i]!;
  }
  let w = width, h = height;
  for (let step = 0; step < steps; step++) {
    levels.push([w, h]);
    for (let y = 0; y < h; y++) yield* transform(block, y * width, 1, w, line, false);
    for (let x = 0; x < w; x++) yield* transform(block, x, width, h, line, false);
    w = Math.ceil(w / 2); h = Math.ceil(h / 2);
  }
  if (options.type === 0) {
    yield* shrink(block, 0, width, height, width, options.threshold, options.percent, options.method, false);
  } else {
    for (let level = 0; level < levels.length; level++) {
      const [w, h] = levels[level]!, lw = Math.ceil(w / 2), lh = Math.ceil(h / 2);
      const regions = [[lw, w - lw, lh], [lh * width, lw, h - lh], [lh * width + lw, w - lw, h - lh]];
      if (level === levels.length - 1) regions.push([0, lw, lh]);
      for (const [start, rw, rh] of regions) {
        yield* shrink(block, start!, rw!, rh!, width, options.threshold, options.percent, options.method, true);
      }
    }
  }
  for (let level = levels.length - 1; level >= 0; level--) {
    const [w, h] = levels[level]!;
    for (let x = 0; x < w; x++) yield* transform(block, x, width, h, line, true);
    for (let y = 0; y < h; y++) yield* transform(block, y * width, 1, w, line, true);
  }
  for (let i = 0; i < width * height; i++) {
    if (i % 4096 === 0) yield;
    pixels[offset + i] = Math.max(0, Math.min(255, Math.trunc(Math.fround(block[i]! + 0.5))));
  }
}

function parseOptions(argument: string) {
  const options = { threshold: 2, method: 2, nsteps: 6, percent: 85, planes: 15, type: 0 };
  const keys = Object.keys(options) as (keyof typeof options)[];
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    if (!keys.includes(key as keyof typeof options)) throw new Error(`vaguedenoiser: unsupported option ${key}`);
    const option = key as keyof typeof options;
    if (separator >= 0) position = keys.indexOf(option) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const min = option === "nsteps" ? 1 : 0;
    const max = { threshold: 3.4028234663852886e38, method: 2, nsteps: 32, percent: 100, planes: 15, type: 1 }[option];
    const constants = option === "method" ? { hard: 0, soft: 1, garrote: 2 } : option === "type" ? { universal: 0, bayes: 1 } : {};
    const value = parseFilterExpression(text, "vaguedenoiser", { ...constants, min, max, default: options[option] });
    if (!text || !Number.isFinite(value) || value < min || value > max) throw new Error(`vaguedenoiser: invalid ${option}`);
    options[option] = option === "threshold" || option === "percent" ? Math.fround(value) : Math.round(value);
  }
  return options;
}

export async function vaguedenoiser(frames: MediaVideoFrame[], argument: string,
  budget: MediaBudgetTracker, signal?: AbortSignal): Promise<MediaVideoFrame[]> {
  const options = parseOptions(argument), first = frames[0];
  if (!first) return frames;
  const { width, height } = first, size = width * height;
  const gray = first.native?.format === 8, planes = gray ? 1 : 3;
  const active = (options.planes & ((1 << planes) - 1)) !== 0;
  const scratch = active ? (size + Math.max(width, height)) * Float32Array.BYTES_PER_ELEMENT : 0;
  let reserved = 0, outputBytes = 0;
  try {
    signal?.throwIfAborted(); budget.checkCpu();
    // allocateMemory records a rejected reservation too; release it on failure.
    reserved += scratch; budget.allocateMemory(scratch);
    const block = new Float32Array(active ? size : 0), line = new Float32Array(active ? Math.max(width, height) : 0);
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const native = frame.native;
      if (frame.width !== width || frame.height !== height || !native || native.rgba !== frame.data ||
        native.width !== width || native.height !== height || native.format !== (gray ? 8 : 5) || native.pixels.length !== size * planes) {
        throw new Error("vaguedenoiser: requires matching retained 8-bit gray or YUV444P frames");
      }
      if (!active) { output.push(frame); continue; }
      const bytes = size * (planes + 4);
      reserved += bytes; outputBytes += bytes; budget.allocateMemory(bytes);
      const pixels = new Uint8Array(native.pixels.length);
      for (let i = 0; i < pixels.length; i += 4096) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        pixels.set(native.pixels.subarray(i, i + 4096), i);
      }
      for (let plane = 0; plane < planes; plane++) {
        if (!(options.planes & (1 << plane))) continue;
        for (const ignored of filterPlane(pixels, plane * size, width, height, block, line, options)) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
      }
      const filtered = { ...native, pixels };
      let data: Uint8Array;
      if (gray) {
        data = new Uint8Array(size * 4);
        for (let i = 0; i < size; i++) {
          if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = pixels[i]!;
          data[i * 4 + 3] = 255;
        }
      } else data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
      output.push({ ...frame, data, native: { ...filtered, rgba: data } });
    }
    reserved -= outputBytes;
    return output;
  } finally {
    budget.releaseMemory(reserved);
  }
}
