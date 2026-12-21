import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type MotionFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

// FFmpeg's five-tap Gaussian kernel quantized to 15 fractional bits.
const kernel = [1785, 8002, 13193, 8002, 1785];

export async function* vmafmotion(
  frames: Iterable<MotionFrame> | AsyncIterable<MotionFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): AsyncGenerator<MotionFrame> {
  if (argument) throw new Error("vmafmotion: unsupported options; supported profile uses defaults");
  let previous: Uint16Array | undefined, row: Uint16Array | undefined;
  let width = 0, height = 0, allocated = 0, count = 0, total = 0, work = 0;
  let failed = false;
  try {
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        source.format === 8 ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("vmafmotion: requires 8-bit grayscale input");
      }
      if (!previous) {
        ({ width, height } = frame);
        if (width < 3 || height < 3) throw new Error("vmafmotion: at least 3x3 pixels are required");
        allocated = (width * height + width) * Uint16Array.BYTES_PER_ELEMENT;
        budget.allocateMemory(allocated);
        previous = new Uint16Array(width * height);
        row = new Uint16Array(width);
      } else if (width !== frame.width || height !== frame.height) {
        throw new Error("vmafmotion: frames must have matching dimensions");
      }
      const pixels = native?.pixels ?? frame.data;
      const stride = native ? 1 : 4;
      let difference = 0;
      for (let y = 0; y < height; y++) {
        // Vertical convolution needs only this scratch row. Compare each horizontal
        // result before replacing its previous-frame value, preserving input storage.
        for (let x = 0; x < width; x++) {
          if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          let sum = 0;
          for (let k = 0; k < kernel.length; k++) {
            let tap = Math.abs(y + k - 2);
            if (tap >= height) tap = 2 * height - tap - 1;
            sum += kernel[k]! * pixels[(tap * width + x) * stride]!;
          }
          row![x] = sum >>> 8;
        }
        for (let x = 0; x < width; x++) {
          if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          let sum = 0;
          for (let k = 0; k < kernel.length; k++) {
            let tap = Math.abs(x + k - 2);
            if (tap >= width) tap = 2 * width - tap - 1;
            sum += kernel[k]! * row![tap]!;
          }
          const value = sum >>> 15;
          const p = y * width + x;
          difference += Math.abs(value - previous[p]!);
          previous[p] = value;
        }
      }
      const score = count ? difference / (width * height * 128) : 0;
      budget.allocateMemory(256 + Object.keys(frame.filterMetadata ?? {}).length * 16);
      count++;
      total += score;
      yield { ...frame, filterMetadata: { ...frame.filterMetadata,
        "lavfi.vmafmotion.score": Math.fround(score).toFixed(2)
      } };
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    budget.releaseMemory(allocated);
    if (!failed && !signal?.aborted && count && diagnostics.logLevel >= 32) {
      const report = `[vmafmotion] VMAF Motion avg: ${(total / count).toFixed(3)}\n`;
      budget.checkOutputBytes(report.length);
      await diagnostics.write(report);
    }
  }
}
