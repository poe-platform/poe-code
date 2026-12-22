import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";

export async function palettegen(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let reserve = true;
  for (const option of argument ? argument.split(":") : []) {
    const equal = option.indexOf("=");
    if (equal < 0 || option.slice(0, equal) !== "reserve_transparent") throw new Error("palettegen: unsupported option");
    reserve = parseFilterBoolean(option.slice(equal + 1), "palettegen: invalid reserve_transparent");
  }
  signal?.throwIfAborted();
  if (!frames.length) return [];
  const capacity = reserve ? 255 : 256;
  // Exact palettes need only distinct RGB values, not per-color counts. Keep the
  // table sorted for bounded binary searches and reject colors needing reduction.
  const scratchBytes = 256 * Uint32Array.BYTES_PER_ELEMENT;
  let outputBytes = 0, count = 0;
  try {
    budget.allocateMemory(scratchBytes);
    const colors = new Uint32Array(256);
    for (const frame of frames) {
      if (!Number.isSafeInteger(frame.width * frame.height) || frame.width <= 0 || frame.height <= 0 ||
          frame.data.length !== frame.width * frame.height * 4) throw new Error("palettegen: invalid RGBA frame");
      for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
        if (pixel % 256 === 0) {
          await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
        }
        const offset = pixel * 4;
        if (frame.data[offset + 3] !== 255) throw new Error("palettegen: requires opaque input");
        const color = frame.data[offset]! << 16 | frame.data[offset + 1]! << 8 | frame.data[offset + 2]!;
        let low = 0, high = count;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (colors[middle]! < color) low = middle + 1;
          else high = middle;
        }
        if (low < count && colors[low] === color) continue;
        if (count === capacity) throw new Error("palettegen: color reduction is not supported");
        colors.copyWithin(low + 1, low, count);
        colors[low] = color;
        count++;
      }
    }
    await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
    budget.recordFrame(16, 16);
    outputBytes = 1024;
    budget.allocateMemory(outputBytes);
    const data = new Uint8Array(outputBytes);
    for (let index = 0; index < 256; index++) {
      const color = colors[Math.min(index, count - 1)]!;
      data[index * 4] = color >>> 16;
      data[index * 4 + 1] = color >>> 8 & 255;
      data[index * 4 + 2] = color & 255;
      data[index * 4 + 3] = 255;
    }
    if (reserve) data.set([0, 255, 0, 0], 255 * 4);
    const output: MediaVideoFrame = { width: 16, height: 16, data, ptsSeconds: 0,
      durationSeconds: frames[0]!.durationSeconds, keyframe: true };
    outputBytes = 0;
    return [output];
  } finally {
    budget.releaseMemory(scratchBytes + outputBytes);
  }
}
