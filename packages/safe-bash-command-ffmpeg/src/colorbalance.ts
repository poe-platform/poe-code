import { scaleVideoPicture, type MediaVideoFrame, type MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { parseFilterBoolean } from "./filter-boolean.js";

export async function colorbalance(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const keys = ["rs", "gs", "bs", "rm", "gm", "bm", "rh", "gh", "bh", "pl"];
  const coefficients = Array<number>(9).fill(0);
  let preserveLightness = false;
  let enable: string | undefined;
  let position = 0;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const part of parts) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position] : part.slice(0, separator).trim();
    if (separator < 0) position++;
    else position = position === 0 ? 1 : 0;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "enable") { enable = text; continue; }
    const index = key === undefined ? -1 : keys.indexOf(key);
    if (index < 0) throw new Error(`colorbalance: unsupported option ${key}`);
    if (key === "pl") {
      preserveLightness = parseFilterBoolean(text, "colorbalance: invalid pl boolean");
      continue;
    }
    const value = parseFilterExpression(text, "colorbalance", {
      min: -1, max: 1, default: 0, PI: Math.PI, E: Math.E, PHI: (1 + Math.sqrt(5)) / 2
    });
    if (!text || !Number.isFinite(value) || value < -1 || value > 1) {
      throw new RangeError(`colorbalance: ${key} must be between -1 and 1`);
    }
    coefficients[index] = Math.fround(value);
  }

  const variables = { n: 0, t: 0, w: 0, h: 0, pos: NaN, NAN: NaN, INF: Infinity };
  if (enable !== undefined) parseFilterExpression(enable, "colorbalance enable", variables, undefined, new Float64Array(10));
  const registers = new Float64Array(10);
  const output: MediaVideoFrame[] = [];
  const rgb = [0, 0, 0];
  for (const [n, frame] of frames.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    if (enable !== undefined) {
      Object.assign(variables, { n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN });
      // FFmpeg evaluates the generic timeline before and during frame dispatch.
      parseFilterExpression(enable, "colorbalance enable", variables, undefined, registers);
      if (!(Math.abs(parseFilterExpression(enable, "colorbalance enable", variables, undefined, registers)) >= 0.5)) {
        output.push(frame);
        continue;
      }
    }
    const retained = frame.native;
    const native = retained?.rgba === frame.data && retained.width === frame.width && retained.height === frame.height &&
      [34, 35, 104, 105].includes(retained.format) ? retained : undefined;
    const channels = native && (native.format === 34 || native.format === 35) ? 3 : 4;
    const maximum = native ? 65535 : 255;
    const stride = native ? channels * 2 : 4;
    const source = native?.pixels ?? frame.data;
    const samples = native ? new DataView(source.buffer, source.byteOffset, source.byteLength) : undefined;
    const littleEndian = native?.format === 35 || native?.format === 105;
    budget.allocateMemory(source.byteLength + (native ? frame.data.byteLength : 0));
    const pixels = new Uint8Array(source);
    const destination = native ? new DataView(pixels.buffer) : undefined;
    for (let offset = 0; offset < pixels.length; offset += stride) {
      if (offset / stride % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      for (let channel = 0; channel < 3; channel++) {
        const value = samples ? samples.getUint16(offset + channel * 2, littleEndian) : source[offset + channel]!;
        rgb[channel] = Math.fround(value / maximum);
      }
      // FFmpeg weights the tones using max + min, before halving for HSL lightness.
      // Keep float arithmetic and nearest-even quantization to match its pixel kernel.
      const lightness = Math.fround(Math.max(...rgb) + Math.min(...rgb));
      const boundary = Math.fround(0.333);
      const scale = Math.fround(0.7);
      const shadows = Math.fround(Math.max(0, Math.min(1, Math.fround(Math.fround(boundary - lightness) * 4 + 0.5))) * scale);
      const midtones = Math.fround(Math.fround(
        Math.max(0, Math.min(1, Math.fround(Math.fround(lightness - boundary) * 4 + 0.5))) *
        Math.max(0, Math.min(1, Math.fround(Math.fround(Math.fround(1 - lightness) - boundary) * 4 + 0.5)))
      ) * scale);
      const highlights = Math.fround(Math.max(0, Math.min(1, Math.fround(Math.fround(Math.fround(lightness + boundary) - 1) * 4 + 0.5))) * scale);
      for (let channel = 0; channel < 3; channel++) {
        let value = Math.fround(rgb[channel]! + Math.fround(coefficients[channel]! * shadows));
        value = Math.fround(value + Math.fround(coefficients[channel + 3]! * midtones));
        value = Math.fround(value + Math.fround(coefficients[channel + 6]! * highlights));
        rgb[channel] = Math.max(0, Math.min(1, value));
      }
      if (preserveLightness) {
        const max = Math.max(...rgb), min = Math.min(...rgb);
        const range = Math.fround(max - min);
        const l = Math.fround(lightness * 0.5);
        let hue = 0;
        if (range !== 0) {
          const channel = rgb.indexOf(max);
          hue = Math.fround(60 * Math.fround(channel * 2 + Math.fround(
            Math.fround(rgb[(channel + 1) % 3]! - rgb[(channel + 2) % 3]!) / range
          )));
          if (hue < 0) hue = Math.fround(hue + 360);
        }
        const saturation = max === 1 || min === 0 ? 0 : Math.fround(range /
          Math.fround(1 - Math.abs(Math.fround(2 * l - 1))));
        const amplitude = Math.fround(saturation * Math.min(l, Math.fround(1 - l)));
        for (let channel = 0; channel < 3; channel++) {
          const k = Math.fround(Math.fround((channel === 0 ? 0 : channel === 1 ? 8 : 4) + Math.fround(hue / 30)) % 12);
          const shape = Math.max(-1, Math.min(Math.fround(k - 3), Math.fround(9 - k), 1));
          rgb[channel] = Math.max(0, Math.min(1, Math.fround(l - Math.fround(amplitude * shape))));
        }
      }
      for (let channel = 0; channel < 3; channel++) {
        const value = Math.fround(rgb[channel]! * maximum);
        const lower = Math.floor(value);
        const rounded = value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
        if (destination) destination.setUint16(offset + channel * 2, rounded, littleEndian);
        else pixels[offset + channel] = rounded;
      }
    }
    if (native) {
      const filtered = { ...native, pixels };
      // The scaler copies native pixels and the RGBA preview into padded WASM buffers.
      const scratch = pixels.byteLength + frame.data.byteLength + 128;
      budget.allocateMemory(scratch);
      try {
        const data = scaleVideoPicture({ ...frame, native: filtered }, frame.width, frame.height)!;
        output.push({ ...frame, data, native: { ...filtered, rgba: data } });
      } finally {
        budget.releaseMemory(scratch);
      }
    } else {
      const balanced = { ...frame, data: pixels };
      delete balanced.native;
      output.push(balanced);
    }
  }
  return output;
}
