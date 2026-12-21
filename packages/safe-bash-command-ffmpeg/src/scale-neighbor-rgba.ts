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
        data[to] = frame.data[from]!;
        data[to + 1] = frame.data[from + 1]!;
        data[to + 2] = frame.data[from + 2]!;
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
