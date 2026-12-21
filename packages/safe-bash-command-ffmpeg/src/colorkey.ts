import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseColorRgba } from "./ffmpeg-colors.js";
import { parseFilterExpression } from "./filter-expression.js";

export function createColorkey(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const keys = ["color", "similarity", "blend"];
  let color = "black", similarity = Math.fround(0.01);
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
      else if (value !== 0) throw new Error("colorkey: only blend=0 hard transparency is supported");
    } else throw new Error(`colorkey: unsupported option ${key}`);
  }
  const [r, g, b] = parseColorRgba(color);
  if (pixelFormat !== "rgba") throw new Error("colorkey: requires 8-bit RGBA input");
  // Squared normalized distance avoids a square root for each hard-key decision.
  const threshold = similarity * similarity * 3 * 255 * 255;
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted(); budget.checkCpu();
    budget.recordFrame(frame.width, frame.height);
    budget.allocateMemory(frame.data.byteLength);
    const data = new Uint8Array(frame.data.length);
    for (let i = 0; i < data.length; i += 4) {
      if (i % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const dr = frame.data[i]! - r, dg = frame.data[i + 1]! - g, db = frame.data[i + 2]! - b;
      data[i] = frame.data[i]!;
      data[i + 1] = frame.data[i + 1]!;
      data[i + 2] = frame.data[i + 2]!;
      data[i + 3] = dr * dr + dg * dg + db * db > threshold ? 255 : 0;
    }
    // Retained source pixels still carry the old alpha and must not bypass this raster.
    const { native: ignoredNative, ...output } = frame;
    return { ...output, data };
  };
}
