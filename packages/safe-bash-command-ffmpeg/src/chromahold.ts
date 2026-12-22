import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseColorRgba } from "./ffmpeg-colors.js";
import { parseFilterBoolean } from "./filter-boolean.js";
import { parseFilterExpression } from "./filter-expression.js";

export function createChromahold(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const keys = ["color", "similarity", "blend", "yuv"];
  let color = "black", similarity = Math.fround(0.01), blend = 0, yuv = false;
  let enable: string | undefined;
  let position = 0;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? keys[position++] : option.slice(0, separator).trim();
    const text = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "color") color = text;
    else if (key === "similarity" || key === "blend") {
      const min = key === "similarity" ? 0.01 : 0;
      const value = parseFilterExpression(text, "chromahold", { min, max: 1, default: key === "similarity" ? 0.01 : 0 });
      if (!text || !Number.isFinite(value) || value < min || value > 1) throw new Error(`chromahold: invalid ${key}`);
      if (key === "similarity") similarity = Math.fround(value);
      else blend = Math.fround(value);
    } else if (key === "yuv") yuv = parseFilterBoolean(text, "chromahold: invalid yuv");
    else if (key === "enable") enable = text;
    else throw new Error(`chromahold: unsupported option ${key}`);
  }
  const [r, g, b] = parseColorRgba(color);
  // FFmpeg's full-range RGB key conversion uses ten-bit fixed-point coefficients.
  const keyU = yuv ? g : ((-173 * r - 339 * g + 512 * b + 511) >> 10) + 128;
  const keyV = yuv ? b : ((512 * r - 429 * g - 83 * b + 511) >> 10) + 128;
  if (pixelFormat !== "yuva444p") throw new Error("chromahold: requires 8-bit yuva444p input");
  const registers = new Float64Array(10);
  return async (frame: MediaVideoFrame, n: number): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted(); budget.checkCpu();
    if (enable !== undefined) {
      const variables = { n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN, NAN: NaN, INF: Infinity };
      // FFmpeg evaluates the generic timeline before and during frame dispatch.
      parseFilterExpression(enable, "chromahold enable", variables, undefined, registers);
      if (!(Math.abs(parseFilterExpression(enable, "chromahold enable", variables, undefined, registers)) >= 0.5)) return frame;
    }
    const { width, height, native } = frame;
    const size = width * height;
    if (!native || native.rgba !== frame.data || native.format !== 79 || native.width !== width || native.height !== height ||
        native.pixels.length !== size * 4) throw new Error("chromahold: requires retained yuva444p samples");
    budget.recordFrame(width, height);
    const bytes = frame.data.byteLength + native.pixels.byteLength;
    try {
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(native.pixels.length);
      for (let i = 0; i < size; i++) {
        if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const u = native.pixels[size + i]!, v = native.pixels[size * 2 + i]!;
        const du = u - keyU, dv = v - keyV;
        const distance = Math.sqrt((du * du + dv * dv) / (255 * 255 * 2));
        const keep = blend > 0.0001 ? 1 - Math.max(0, Math.min(1, (distance - similarity) / blend))
          : distance > similarity ? 0 : 1;
        pixels[i] = native.pixels[i]!;
        pixels[size * 3 + i] = native.pixels[size * 3 + i]!;
        // Byte assignment truncates the attenuated chroma, as native FFmpeg does.
        pixels[size + i] = 128 + (u - 128) * keep;
        pixels[size * 2 + i] = 128 + (v - 128) * keep;
      }
      const output = { ...native, pixels };
      const data = scaleVideoPicture({ ...frame, native: output }, width, height)!;
      signal?.throwIfAborted(); budget.checkCpu();
      return { ...frame, data, native: { ...output, rgba: data } };
    } catch (error) {
      budget.releaseMemory(bytes);
      throw error;
    }
  };
}
