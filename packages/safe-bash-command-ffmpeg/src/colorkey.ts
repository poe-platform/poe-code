import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseColorRgba } from "./ffmpeg-colors.js";
import { parseFilterExpression } from "./filter-expression.js";

export function createColorkey(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const keys = ["color", "similarity", "blend"];
  let color = "black", similarity = Math.fround(0.01), blend = 0;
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
      const value = parseFilterExpression(text, "colorkey", { min, max: 1, default: key === "similarity" ? 0.01 : 0 });
      if (!text || !Number.isFinite(value) || value < min || value > 1) throw new Error(`colorkey: invalid ${key}`);
      if (key === "similarity") similarity = Math.fround(value);
      else blend = Math.fround(value);
    } else if (key === "enable") {
      enable = text;
    } else throw new Error(`colorkey: unsupported option ${key}`);
  }
  const [r, g, b] = parseColorRgba(color);
  if (pixelFormat !== "rgba") throw new Error("colorkey: requires 8-bit RGBA input");
  // Squared normalized distance avoids a square root for each hard-key decision.
  const threshold = similarity * similarity * 3 * 255 * 255;
  const inverseBlend = blend > 0.0001 ? 1 / blend : 0;
  const registers = new Float64Array(10);
  return async (frame: MediaVideoFrame, n: number): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted(); budget.checkCpu();
    if (enable !== undefined) {
      const variables = { n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN, NAN: NaN, INF: Infinity };
      // FFmpeg evaluates the generic timeline before and during frame dispatch.
      parseFilterExpression(enable, "colorkey enable", variables, undefined, registers);
      if (!(Math.abs(parseFilterExpression(enable, "colorkey enable", variables, undefined, registers)) >= 0.5)) return frame;
    }
    budget.recordFrame(frame.width, frame.height);
    try {
      budget.allocateMemory(frame.data.byteLength);
      const data = new Uint8Array(frame.data.length);
      for (let i = 0; i < data.length; i += 4) {
        if (i % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const dr = frame.data[i]! - r, dg = frame.data[i + 1]! - g, db = frame.data[i + 2]! - b;
        const distanceSquared = dr * dr + dg * dg + db * db;
        data[i] = frame.data[i]!;
        data[i + 1] = frame.data[i + 1]!;
        data[i + 2] = frame.data[i + 2]!;
        // Uint8Array truncates the clipped fractional alpha, replacing authored alpha.
        data[i + 3] = inverseBlend
          ? 255 * Math.max(0, Math.min(1, (Math.sqrt(distanceSquared / (3 * 255 * 255)) - similarity) * inverseBlend))
          : distanceSquared > threshold ? 255 : 0;
      }
      signal?.throwIfAborted(); budget.checkCpu();
      // Retained source pixels still carry the old alpha and must not bypass this raster.
      const { native: ignoredNative, ...output } = frame;
      return { ...output, data };
    } catch (error) {
      budget.releaseMemory(frame.data.byteLength);
      throw error;
    }
  };
}
