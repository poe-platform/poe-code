import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function colorlevels(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const keys = ["rimin", "gimin", "bimin", "aimin", "rimax", "gimax", "bimax", "aimax",
    "romin", "gomin", "bomin", "aomin", "romax", "gomax", "bomax", "aomax", "preserve"];
  const values: number[] = keys.map((_, index) => index < 16 && Math.floor(index / 4) % 2 ? 1 : 0);
  const modes = { none: 0, lum: 1, max: 2, avg: 3, sum: 4, nrm: 5, pwr: 6 };
  let enable: string | undefined;
  let position = 0;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const part of parts) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "enable") { enable = text; continue; }
    const index = key === undefined ? -1 : keys.indexOf(key);
    if (index < 0) throw new Error(`colorlevels: unsupported option ${key}`);
    const min = index < 8 ? -1 : 0;
    const max = index === 16 ? 6 : 1;
    const value = parseFilterExpression(text, "colorlevels", {
      min, max, default: index < 16 && Math.floor(index / 4) % 2 ? 1 : 0,
      ...(index === 16 ? modes : {})
    });
    if (!text || !Number.isFinite(value) || value < min || value > max) {
      throw new RangeError(`colorlevels: ${key} must be between ${min} and ${max}`);
    }
    values[index] = index === 16 ? roundToEven(value) : value;
  }
  if (pixelFormat !== undefined && !["rgb24", "bgr24", "rgba", "bgra", "rgb48le", "rgba64le"].includes(pixelFormat)) {
    throw new Error("colorlevels: requires 8-bit packed RGB/RGBA or rgb48le/rgba64le input");
  }
  const preserve = values[16]!;
  const output: MediaVideoFrame[] = [];
  budget.allocateMemory(256);
  try {
    const registers = new Float64Array(10);
    const endpoints = new Float64Array(16);
    const coefficients = new Float32Array(4);
    const mapped = new Int32Array(4);
    const original = new Int32Array(4);
    const f = Math.fround;
    for (const [n, frame] of frames.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (enable !== undefined) {
        const variables = { n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN, NAN: NaN, INF: Infinity };
        parseFilterExpression(enable, "colorlevels enable", variables, undefined, registers);
        if (!(Math.abs(parseFilterExpression(enable, "colorlevels enable", variables, undefined, registers)) >= 0.5)) {
          output.push(frame);
          continue;
        }
      }
      const retained = frame.native;
      const native = retained?.rgba === frame.data && retained.width === frame.width && retained.height === frame.height &&
        [34, 35, 104, 105].includes(retained.format) ? retained : undefined;
      if (!native && (pixelFormat === "rgb48le" || pixelFormat === "rgba64le")) {
        throw new Error("colorlevels: requires retained 16-bit RGB samples");
      }
      const channels = native ? (native.format === 34 || native.format === 35 ? 3 : 4)
        : pixelFormat === "rgb24" || pixelFormat === "bgr24" ? 3 : 4;
      const maximum = native ? 65535 : 255;
      const stride = native ? channels * 2 : 4;
      const source = native?.pixels ?? frame.data;
      const samples = native ? new DataView(source.buffer, source.byteOffset, source.byteLength) : undefined;
      const littleEndian = native?.format === 35 || native?.format === 105;
      for (let index = 0; index < endpoints.length; index++) endpoints[index] = roundToEven(values[index]! * maximum);
      for (let channel = 0; channel < channels; channel++) {
        const autoMin = endpoints[channel]! < 0;
        const autoMax = endpoints[channel + 4]! < 0;
        if (autoMin || autoMax) {
          let min = maximum, max = 0;
          for (let offset = 0; offset < source.length; offset += stride) {
            if (offset / stride % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
            budget.checkCpu();
            const value = samples ? samples.getUint16(offset + channel * 2, littleEndian) : source[offset + channel]!;
            min = Math.min(min, value);
            max = Math.max(max, value);
          }
          if (autoMin) endpoints[channel] = min;
          if (autoMax) endpoints[channel + 4] = max;
        }
        coefficients[channel] = (endpoints[channel + 12]! - endpoints[channel + 8]!) /
          (endpoints[channel + 4]! - endpoints[channel]!);
      }
      budget.allocateMemory(source.byteLength + (native ? frame.data.byteLength : 0));
      const pixels = new Uint8Array(source.length);
      const destination = native ? new DataView(pixels.buffer) : undefined;
      for (let offset = 0; offset < pixels.length; offset += stride) {
        if (offset / stride % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
        budget.checkCpu();
        for (let channel = 0; channel < channels; channel++) {
          // Native quantizes endpoints to nearest even, then truncates float32 mapping.
          original[channel] = samples ? samples.getUint16(offset + channel * 2, littleEndian) : source[offset + channel]!;
          mapped[channel] = f(f((original[channel]! - endpoints[channel]!) * coefficients[channel]!) + endpoints[channel + 8]!);
        }
        if (preserve) {
          const before = colorValue(original[0]!, original[1]!, original[2]!, preserve, maximum);
          const after = colorValue(mapped[0]!, mapped[1]!, mapped[2]!, preserve, maximum);
          if (after > 0) {
            const ratio = f(before / after);
            for (let channel = 0; channel < 3; channel++) mapped[channel] = f(mapped[channel]! * ratio);
          }
        }
        for (let channel = 0; channel < channels; channel++) {
          const value = Math.max(0, Math.min(maximum, mapped[channel]!));
          if (destination) destination.setUint16(offset + channel * 2, value, littleEndian);
          else pixels[offset + channel] = value;
        }
        if (!native && channels === 3) pixels[offset + 3] = 255;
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
    }
    return output;
  } finally {
    budget.releaseMemory(256);
  }
}

function roundToEven(value: number): number {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + Math.abs(lower % 2) : Math.round(value);
}

function colorValue(r: number, g: number, b: number, mode: number, maximum: number): number {
  const f = Math.fround;
  if (mode === 1) return f(Math.max(r, g, b) + Math.min(r, g, b));
  if (mode === 2) return Math.max(r, g, b);
  if (mode === 3) return f(f(f(f(r + g) + b) + 1) / 3);
  if (mode === 4) return f(f(r + g) + b);
  r = f(r / maximum); g = f(g / maximum); b = f(b / maximum);
  if (mode === 5) return f(Math.sqrt(f(f(f(r * r) + f(g * g)) + f(b * b))));
  return f(Math.cbrt(f(f(f(f(r * r) * r) + f(f(g * g) * g)) + f(f(b * b) * b))));
}
