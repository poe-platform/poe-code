import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { parseColorRgba } from "./ffmpeg-colors.js";

function blend(fill: number, source: number, position: number, size: number): number {
  // FFmpeg truncates each fixed-point term before adding and shifting.
  return (Math.trunc(fill * 256 * position / size) + Math.trunc(source * 256 * (size - position) / size)) >> 8;
}

export function createFillbordersFade(
  argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal
) {
  const keys = ["left", "right", "top", "bottom", "mode", "color"];
  const borders: [number, number, number, number] = [0, 0, 0, 0];
  let position = 0, mode = 0, color = parseColorRgba("black");
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? keys[position++] : option.slice(0, separator).trim();
    const index = keys.indexOf(key ?? "");
    if (index < 0) throw new Error(`fillborders: unsupported option ${key}`);
    const text = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "color") { color = parseColorRgba(text); continue; }
    const value = parseFilterExpression(text, "fillborders", { fade: 5, min: 0, max: 2147483647, default: 0 });
    if (!Number.isFinite(value) || value < 0 || value > 2147483647) throw new Error(`fillborders: invalid ${key}`);
    const rounded = value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
    if (key === "mode") mode = rounded;
    else borders[index] = rounded;
  }
  if (mode !== 5) throw new Error("fillborders: requires mode=fade");
  if (pixelFormat !== "gbrp" && pixelFormat !== "gbrap") throw new Error("fillborders: fade requires 8-bit gbrp or gbrap input");
  const [left, right, top, bottom] = borders;
  const channels = pixelFormat === "gbrap" ? 4 : 3;
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted();
    const { width, height } = frame;
    if (left * 2 > width || right * 2 > width || top * 2 > height || bottom * 2 > height) {
      throw new Error("fillborders: borders are bigger than input frame size");
    }
    if (frame.data.length !== width * height * 4) throw new Error("fillborders: invalid RGBA frame");
    budget.recordFrame(width, height);
    const bytes = frame.data.byteLength;
    let completed = false;
    try {
      budget.allocateMemory(bytes);
      const data = new Uint8Array(bytes);
      for (let y = 0; y < height; y++) {
        const verticalSize = y < top ? top : y >= height - bottom ? bottom : 0;
        const verticalPosition = y < top ? top - y : y - (height - bottom);
        for (let x = 0; x < width; x++) {
          const pixel = y * width + x;
          if (pixel % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const horizontalSize = x < left ? left : x >= width - right ? right : 0;
          const horizontalPosition = x < left ? left - x : x - (width - right);
          for (let channel = 0; channel < channels; channel++) {
            let value = frame.data[pixel * 4 + channel]!;
            if (verticalSize) value = blend(color[channel]!, value, verticalPosition, verticalSize);
            if (horizontalSize) value = blend(color[channel]!, value, horizontalPosition, horizontalSize);
            data[pixel * 4 + channel] = value;
          }
          if (channels === 3) data[pixel * 4 + 3] = 255;
        }
      }
      signal?.throwIfAborted(); budget.checkCpu();
      completed = true;
      const { native: ignoredNative, ...output } = frame;
      return { ...output, data };
    } finally {
      if (!completed) budget.releaseMemory(bytes);
    }
  };
}
