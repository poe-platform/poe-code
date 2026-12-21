import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function varblur(
  main: MediaVideoFrame[], radiusMap: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { min_r: 0, max_r: 8, planes: 15 };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["min_r", "max_r", "planes"][index] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key !== "min_r" && key !== "max_r" && key !== "planes") throw new Error(`varblur: unsupported option ${key}`);
    const value = Number(text);
    const min = key === "max_r" ? 1 : 0;
    const max = key === "min_r" ? 254 : key === "max_r" ? 255 : 15;
    if (!text || !Number.isInteger(value) || value < min || value > max) throw new Error(`varblur: invalid ${key}`);
    options[key] = value;
  }
  options.max_r = Math.max(options.max_r, options.min_r + 1);
  if (main.length !== radiusMap.length) throw new Error("varblur: inputs must have matching frame counts");
  const output: MediaVideoFrame[] = [];
  const minRadius = 2 * options.min_r + 1;
  const scale = Math.fround(2 * (options.max_r - options.min_r) / 255);
  for (const [index, frame] of main.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const other = radiusMap[index]!;
    const { width, height } = frame;
    if (width !== other.width || height !== other.height) throw new Error("varblur: inputs must have matching dimensions");
    if (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
        Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
      throw new Error("varblur: inputs must have matching timestamps and frame durations");
    }
    if ([frame, other].some(input => !input.native || input.native.format !== 8 ||
        input.native.rgba !== input.data || input.native.width !== width || input.native.height !== height ||
        input.native.pixels.length !== width * height)) {
      throw new Error("varblur: requires native 8-bit gray inputs");
    }
    if (!(options.planes & 1)) { output.push(frame); continue; }
    if (width < 2 || height < 2) throw new Error("varblur: requires dimensions of at least 2x2");
    const source = frame.native!;
    const radiusPixels = other.native!.pixels;
    budget.recordFrame(width, height);
    budget.allocateMemory(width * height * 5);
    const pixels = new Uint8Array(width * height);
    const data = new Uint8Array(pixels.length * 4);
    const scratchBytes = width * height * Uint32Array.BYTES_PER_ELEMENT;
    budget.allocateMemory(scratchBytes);
    try {
      const sums = new Uint32Array(width * height);
      let work = 0;
      // Exclusive summed-area coordinates match the native filter's clipped boxes.
      for (let y = 1; y < height; y++) {
        let row = 0;
        for (let x = 1; x < width; x++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          row += source.pixels[(y - 1) * width + x - 1]!;
          sums[y * width + x] = sums[(y - 1) * width + x]! + row;
        }
      }
      const average = (x: number, y: number, radius: number) => {
        const left = Math.max(0, x - radius), right = Math.min(width - 1, x + radius);
        const top = Math.max(0, y - radius), bottom = Math.min(height - 1, y + radius);
        const sum = (sums[bottom * width + right]! + sums[top * width + left]! -
          sums[bottom * width + left]! - sums[top * width + right]!) >>> 0;
        return Math.floor(sum / ((right - left) * (bottom - top)));
      };
      for (let offset = 0; offset < pixels.length; offset++) {
        if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const radius = Math.fround(minRadius + Math.fround(Math.max(0, 2 * radiusPixels[offset]! + 1 - minRadius) * scale));
        const lowerRadius = Math.floor(radius);
        const first = average(offset % width, Math.floor(offset / width), lowerRadius);
        const second = average(offset % width, Math.floor(offset / width), lowerRadius + 1);
        const value = Math.fround(first + Math.fround((second - first) * (radius - lowerRadius)));
        const lower = Math.floor(value);
        const rounded = value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
        pixels[offset] = rounded;
        data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = rounded;
        data[offset * 4 + 3] = 255;
      }
      output.push({ ...frame, data, native: { ...source, pixels, rgba: data } });
    } finally { budget.releaseMemory(scratchBytes); }
  }
  return output;
}
