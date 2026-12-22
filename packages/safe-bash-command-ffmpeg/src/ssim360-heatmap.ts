import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Each CSV line after the video ID supplies one frame's row-major heat map. */
export async function* heatmapRows(
  data: string, width: number, height: number, budget: MediaBudgetTracker, signal?: AbortSignal
): AsyncGenerator<Float32Array> {
  let start = 0;
  for (; start < data.length && data[start] !== "\n"; start++) {
    if (start % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
  }
  if (start === data.length) throw new Error("ssim360: invalid heatmap syntax");
  start++;
  const bytes = width * height * 4;
  try {
    budget.allocateMemory(bytes);
    const map = new Float32Array(width * height);
    while (start < data.length) {
      map.fill(0);
      let cell = -1, token = start;
      for (; start <= data.length; start++) {
        if (start % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const char = data[start];
        if (char === "," || char === "\n" || start === data.length) {
          if (start > token) {
            if (cell >= map.length) throw new Error("ssim360: too many entries in a heat map");
            if (cell >= 0) map[cell] = Number.parseFloat(data.slice(token, start)) || 0;
            cell++;
          }
          token = start + 1;
          if (char !== ",") break;
        }
      }
      start++;
      yield map;
    }
  } finally { budget.releaseMemory(bytes); }
}
