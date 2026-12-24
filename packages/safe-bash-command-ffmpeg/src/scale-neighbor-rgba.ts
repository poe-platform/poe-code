import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function scaleNeighborRgba(
  frame: MediaVideoFrame, width: number, height: number, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame> {
  signal?.throwIfAborted();
  budget.checkCpu();
  if (width === frame.width && height === frame.height) return frame;
  const outputBytes = width * height * 4;
  let completed = false;
  try {
    budget.allocateMemory(outputBytes);
    const data = new Uint8Array(outputBytes);
    const xStep = Math.round(frame.width * 65536 / width);
    const yStep = Math.round(frame.height * 65536 / height);
    // swscale halves packed RGB input chroma for reductions of at least 2x.
    // FFmpeg 8 disables this for odd input widths, which cannot form full pairs.
    const halfChroma = frame.width % 2 === 0 && width <= frame.width / 2;
    const chromaStep = Math.round(frame.width / 2 * 65536 / width);
    let work = 0;
    for (let y = 0; y < height; y++) {
      const sy = Math.min(frame.height - 1, Math.floor((y + 0.5) * yStep / 65536));
      for (let x = 0; x < width; x++) {
        if (++work % 1024 === 0) {
          await yieldTurn(signal);
          signal?.throwIfAborted();
          budget.checkCpu();
        }
        const sx = Math.min(frame.width - 1, Math.floor((x + 0.5) * xStep / 65536));
        const from = (sy * frame.width + sx) * 4;
        const to = (y * width + x) * 4;
        if (halfChroma) {
          const cx = Math.min(frame.width / 2 - 1, Math.floor((x + 0.5) * chromaStep / 65536));
          const chroma = (sy * frame.width + cx * 2) * 4;
          const r = frame.data[chroma]! + frame.data[chroma + 4]!;
          const g = frame.data[chroma + 1]! + frame.data[chroma + 5]!;
          const b = frame.data[chroma + 2]! + frame.data[chroma + 6]!;
          // Retain libswscale's 14-bit BT.601 input precision. Luma is point
          // sampled independently; only chroma combines adjacent input pixels.
          const luma = (((8414 * frame.data[from]! + 16519 * frame.data[from + 1]! +
            3208 * frame.data[from + 2]! + 524544) >> 9) * 8 - 8192) * 9539 + 2097152;
          const u = ((-4865 * r - 9528 * g + 14392 * b + 8389120) >> 10) * 8 - 65536;
          const v = ((14392 * r - 12061 * g - 2332 * b + 8389120) >> 10) * 8 - 65536;
          data[to] = Math.max(0, Math.min(255, (luma + v * 13075) >> 22));
          data[to + 1] = Math.max(0, Math.min(255, (luma - v * 6660 - u * 3209) >> 22));
          data[to + 2] = Math.max(0, Math.min(255, (luma + u * 16525) >> 22));
        } else {
          data[to] = frame.data[from]!;
          data[to + 1] = frame.data[from + 1]!;
          data[to + 2] = frame.data[from + 2]!;
        }
        // swscale expands packed alpha by 257, then rounds back from 8 fractional bits.
        data[to + 3] = Math.min(255, Math.round(frame.data[from + 3]! * 257 / 256));
      }
    }
    signal?.throwIfAborted();
    budget.checkCpu();
    completed = true;
    return { ...frame, width, height, data };
  } finally {
    if (!completed) budget.releaseMemory(outputBytes);
  }
}
