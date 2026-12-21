import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { filteredDither } from "./format-yuv.js";
import { parseFilterExpression } from "./filter-expression.js";

export async function removegrain(
  frames: MediaVideoFrame[], options: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const modes = [0, 0, 0, 0];
  let enable: string | undefined;
  for (const [position, option] of (options ? options.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? `m${position}` : option.slice(0, separator).trim();
    const value = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "enable") { enable = value; continue; }
    const plane = ["m0", "m1", "m2", "m3"].indexOf(key);
    if (plane < 0) throw new Error(`removegrain: unsupported option ${key}`);
    const mode = parseFilterExpression(value, "removegrain", { min: 0, max: 24, default: 0 });
    if (![0, 1, 4].includes(mode)) throw new Error("removegrain: only modes 0, 1 and 4 are supported");
    modes[plane] = mode;
  }
  const output: MediaVideoFrame[] = [];
  budget.allocateMemory(8);
  const neighbors = new Uint8Array(8);
  let work = 0;
  try {
    for (const [n, frame] of frames.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height
        ? source : undefined;
      if (native ? ![8, 29, 30].includes(native.format) : pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("removegrain: requires grayscale input");
      }
      const enabled = modes[0] !== 0 && (enable === undefined || Math.abs(parseFilterExpression(enable, "removegrain enable", {
        n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN
      })) >= 0.5);
      const highDepth = native && [29, 30].includes(native.format)
        ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
      if (!enabled && !highDepth) {
        output.push(frame);
        continue;
      }
      const { width, height } = frame;
      budget.allocateMemory(width * height * 5);
      const pixels = new Uint8Array(width * height);
      const data = new Uint8Array(width * height * 4);
      const read = (index: number): number => {
        if (!highDepth) return native ? native.pixels[index]! : frame.data[index * 4]!;
        // removegrain negotiates gray8. Reduce depth before ranking, with full-frame ordered dithering.
        const sample = highDepth.getUint16(index * 2, native!.format === 30);
        return (sample - (sample >> 8) + filteredDither[Math.floor(index / width) & 7]![index % width & 7]!) >> 8;
      };
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          // Bound the eight reads and rank selection per pixel, including wide rows.
          if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          work += 64;
          const index = y * width + x;
          let value = read(index);
          if (enabled && x > 0 && y > 0 && x < width - 1 && y < height - 1) {
            neighbors[0] = read(index - width - 1);
            neighbors[1] = read(index - width);
            neighbors[2] = read(index - width + 1);
            neighbors[3] = read(index - 1);
            neighbors[4] = read(index + 1);
            neighbors[5] = read(index + width - 1);
            neighbors[6] = read(index + width);
            neighbors[7] = read(index + width + 1);
            let lower = 255, upper = 0;
            if (modes[0] === 1) {
              for (const neighbor of neighbors) { lower = Math.min(lower, neighbor); upper = Math.max(upper, neighbor); }
            } else {
              neighbors.sort();
              lower = neighbors[3]!;
              upper = neighbors[4]!;
            }
            value = Math.max(lower, Math.min(upper, value));
          }
          pixels[index] = value;
          data[index * 4] = data[index * 4 + 1] = data[index * 4 + 2] = value;
          data[index * 4 + 3] = 255;
        }
      }
      output.push({ ...frame, data, native: {
        ...native, pixels, rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1
      } });
    }
    return output;
  } finally {
    budget.releaseMemory(neighbors.byteLength);
  }
}
