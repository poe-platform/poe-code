import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function huesaturation(frames: readonly MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal): Promise<MediaVideoFrame[]> {
  const options = { hue: 0, saturation: 0, intensity: 0, colors: 63, strength: 1, rw: 0.333, gw: 0.334, bw: 0.333, lightness: 0 };
  const keys = Object.keys(options) as (keyof typeof options)[];
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    if (!keys.includes(key as keyof typeof options)) throw new Error(`huesaturation: unsupported option ${key}`);
    const name = key as keyof typeof options;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (name === "colors") {
      let position = 0;
      let colors = text[0] === "+" || text[0] === "-" ? options.colors : 0;
      do {
        const remove = text[position] === "-";
        if (text[position] === "+" || remove) position++;
        const start = position;
        while (position < text.length && text[position] !== "+" && text[position] !== "-") position++;
        const bits = parseFilterExpression(text.slice(start, position), "huesaturation colors", {
          r: 1, y: 2, g: 4, c: 8, b: 16, m: 32, a: 63
        });
        if (start === position || !Number.isInteger(bits) || bits < 0 || bits > 63) throw new Error("huesaturation: invalid colors");
        colors = remove ? colors & ~bits : colors | bits;
      } while (position < text.length);
      options.colors = colors;
      continue;
    }
    const min = name === "hue" ? -180 : name === "saturation" || name === "intensity" ? -1 : 0;
    const max = name === "hue" ? 180 : name === "strength" ? 100 : 1;
    const value = parseFilterExpression(text, "huesaturation", { min, max, default: options[name] });
    if (!text || !Number.isFinite(value) || value < min || value > max ||
        (name === "lightness" && !Number.isInteger(value))) {
      throw new Error(`huesaturation: invalid ${name}`);
    }
    options[name] = Math.fround(value);
  }
  signal?.throwIfAborted();
  budget.checkCpu();
  if (options.strength === 0 || options.colors === 0 ||
      (options.hue === 0 && options.saturation === 0 && options.intensity === 0)) return [...frames];

  // Compose in single precision, then quantize once to FFmpeg's 16-bit fixed-point coefficients.
  const f = Math.fround;
  const intensity = f(1 + options.intensity), saturation = f(1 + options.saturation);
  const weights = [options.rw, options.gw, options.bw].map(f);
  let matrix = weights.map((weight, row) => [0, 1, 2].map(column =>
    f(intensity * f(f(f(1 - saturation) * weight) + (row === column ? saturation : 0)))));
  const multiply = (right: number[][]) => {
    matrix = matrix.map(row => [0, 1, 2].map(column =>
      f(f(f(row[0]! * right[0]![column]!) + f(row[1]! * right[1]![column]!)) + f(row[2]! * right[2]![column]!))));
  };
  const x = f(1 / f(Math.SQRT2)), ys = f(-1 / f(Math.sqrt(3))), yc = f(Math.SQRT2 / f(Math.sqrt(3)));
  multiply([[1, 0, 0], [0, x, x], [0, -x, x]]);
  multiply([[yc, 0, -ys], [0, 1, 0], [ys, 0, yc]]);
  let shearX = 0, shearY = 0;
  if (options.lightness) {
    // FFmpeg 7 substitutes the green weight for the red weight when transforming this point.
    const light = [0, 1, 2].map(column => f(f(f(weights[1]! * matrix[0]![column]!) +
      f(weights[1]! * matrix[1]![column]!)) + f(weights[2]! * matrix[2]![column]!)));
    shearX = f(light[0]! / light[2]!);
    shearY = f(light[1]! / light[2]!);
    if (!Number.isFinite(shearX) || !Number.isFinite(shearY)) throw new Error("huesaturation: undefined lightness weights");
    multiply([[1, 0, shearX], [0, 1, shearY], [0, 0, 1]]);
  }
  const angle = f(options.hue * Math.PI / 180), sine = f(Math.sin(angle)), cosine = f(Math.cos(angle));
  multiply([[cosine, sine, 0], [-sine, cosine, 0], [0, 0, 1]]);
  if (options.lightness) multiply([[1, 0, -shearX], [0, 1, -shearY], [0, 0, 1]]);
  multiply([[yc, 0, ys], [0, 1, 0], [-ys, 0, yc]]);
  multiply([[1, 0, 0], [0, x, -x], [0, x, x]]);
  matrix = matrix.map(row => row.map(value => {
    const scaled = value * 65536, lower = Math.floor(scaled);
    return scaled - lower === 0.5 ? lower + (lower % 2 === 0 ? 0 : 1) : Math.round(scaled);
  }));
  let work = 0, allocated = 0;
  const output: MediaVideoFrame[] = [];
  try {
    for (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      budget.recordFrame(frame.width, frame.height);
      budget.checkSamples(work += frame.width * frame.height * 3);
      allocated += frame.data.byteLength;
      budget.allocateMemory(frame.data.byteLength);
      const data = new Uint8Array(frame.data.length);
      for (let offset = 0; offset < data.length; offset += 4) {
        if (offset % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const r = frame.data[offset]!, g = frame.data[offset + 1]!, b = frame.data[offset + 2]!;
        let blend = 255;
        if (options.strength < 99 || options.colors !== 63) {
          let difference = 0;
          if (options.colors & 1) difference = Math.max(difference, r - Math.max(g, b));
          if (options.colors & 2) difference = Math.max(difference, Math.min(r, g) - b);
          if (options.colors & 4) difference = Math.max(difference, g - Math.max(r, b));
          if (options.colors & 8) difference = Math.max(difference, Math.min(g, b) - r);
          if (options.colors & 16) difference = Math.max(difference, b - Math.max(r, g));
          if (options.colors & 32) difference = Math.max(difference, Math.min(r, b) - g);
          blend = Math.trunc(Math.min(255, f(difference * options.strength)));
        }
        for (let channel = 0; channel < 3; channel++) {
          const transformed = Math.floor((r * matrix[0]![channel]! + g * matrix[1]![channel]! + b * matrix[2]![channel]!) / 65536);
          const original = frame.data[offset + channel]!;
          const value = options.strength >= 99 && options.colors === 63 ? transformed
            : original + Math.floor(((transformed - original) * blend + 128) * 257 / 65536);
          data[offset + channel] = Math.max(0, Math.min(255, value));
        }
        data[offset + 3] = frame.data[offset + 3]!;
      }
      const { native: ignoredNative, ...rest } = frame;
      output.push({ ...rest, data });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(allocated);
    throw error;
  }
}
