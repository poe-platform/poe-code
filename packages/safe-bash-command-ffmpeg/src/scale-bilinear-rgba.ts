import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { scaleWeights } from "./scale.js";

export async function scaleBilinearRgba(
  frame: MediaVideoFrame, width: number, height: number, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame> {
  signal?.throwIfAborted();
  budget.checkCpu();
  if (width === frame.width && height === frame.height) return frame;
  const outputBytes = width * height * 4;
  const halfChroma = frame.width % 2 === 0 && width <= frame.width / 2;
  const chromaWidth = halfChroma ? frame.width / 2 : frame.width;
  // Separable filtering retains four signed 15-bit channels after the horizontal
  // pass. Reserve the intermediate and conservative JS coefficient storage first.
  const scratchBytes = width * frame.height * 8 + 256 + (2 * width + height) * 64
    + 48 * (2 * width * (1 + Math.ceil(2 * Math.max(1, frame.width / width)))
      + height * (1 + Math.ceil(2 * Math.max(1, frame.height / height))));
  let completed = false;
  try {
    budget.allocateMemory(outputBytes + scratchBytes);
    const horizontal = scaleWeights(frame.width, width, "bilinear");
    const chroma = halfChroma ? scaleWeights(chromaWidth, width, "bilinear") : horizontal;
    const vertical = scaleWeights(frame.height, height, "bilinear");
    for (const [weights, precision] of [[horizontal, 16384], ...(halfChroma ? [[chroma, 16384] as const] : []), [vertical, 4096]] as const) {
      for (const taps of weights) {
        for (let i = taps.length - 1; i > 0; i--) {
          if (taps[i]!.index === taps[i - 1]!.index) {
            taps[i - 1]!.weight += taps[i]!.weight;
            taps.splice(i, 1);
          }
        }
        let error = 0;
        for (const tap of taps) {
          const value = tap.weight * precision + error;
          tap.weight = Math.round(value);
          error = value - tap.weight;
        }
      }
    }
    signal?.throwIfAborted();
    budget.checkCpu();
    const intermediate = new Int16Array(width * frame.height * 4);
    const data = new Uint8Array(outputBytes);
    let work = 0;
    for (let y = 0; y < frame.height; y++) {
      for (let x = 0; x < width; x++) {
        let luma = 0, alpha = 0, u = 0, v = 0;
        for (const tap of horizontal[x]!) {
          if (++work % 1024 === 0) {
            await yieldTurn(signal);
            budget.checkCpu();
          }
          const from = (y * frame.width + tap.index) * 4;
          const r = frame.data[from]!, g = frame.data[from + 1]!, b = frame.data[from + 2]!;
          luma += ((8414 * r + 16519 * g + 3208 * b + 524544) >> 9) * tap.weight;
          const a = frame.data[from + 3]!;
          alpha += ((a << 6) | (a >> 2)) * tap.weight;
        }
        for (const tap of chroma[x]!) {
          if (++work % 1024 === 0) {
            await yieldTurn(signal);
            budget.checkCpu();
          }
          const from = (y * frame.width + tap.index * (halfChroma ? 2 : 1)) * 4;
          const r = frame.data[from]! + (halfChroma ? frame.data[from + 4]! : 0);
          const g = frame.data[from + 1]! + (halfChroma ? frame.data[from + 5]! : 0);
          const b = frame.data[from + 2]! + (halfChroma ? frame.data[from + 6]! : 0);
          const offset = halfChroma ? 8389120 : 4194560;
          const shift = halfChroma ? 10 : 9;
          u += ((-4865 * r - 9528 * g + 14392 * b + offset) >> shift) * tap.weight;
          v += ((14392 * r - 12061 * g - 2332 * b + offset) >> shift) * tap.weight;
        }
        const to = (y * width + x) * 4;
        intermediate[to] = luma >> 13;
        intermediate[to + 1] = u >> 13;
        intermediate[to + 2] = v >> 13;
        intermediate[to + 3] = alpha >> 13;
      }
    }
    const verticalSize = vertical.reduce((max, taps) => Math.max(max,
      taps.reduce((count, tap) => count + Number(tap.weight !== 0), 0)), 0);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // swscale's two-tap packed converter truncates; the general converter
        // rounds to nine fractional bits before the limited-range RGB conversion.
        let luma = verticalSize > 2 ? 512 : 0, u = luma, v = luma, alpha = 262144;
        for (const tap of vertical[y]!) {
          if (++work % 1024 === 0) {
            await yieldTurn(signal);
            budget.checkCpu();
          }
          const from = (tap.index * width + x) * 4;
          luma += intermediate[from]! * tap.weight;
          u += intermediate[from + 1]! * tap.weight;
          v += intermediate[from + 2]! * tap.weight;
          alpha += intermediate[from + 3]! * tap.weight;
        }
        luma = ((luma >> 10) - 8192) * 9539 + 2097152;
        u = (u >> 10) - 65536;
        v = (v >> 10) - 65536;
        const to = (y * width + x) * 4;
        data[to] = Math.max(0, Math.min(255, (luma + v * 13075) >> 22));
        data[to + 1] = Math.max(0, Math.min(255, (luma - v * 6660 - u * 3209) >> 22));
        data[to + 2] = Math.max(0, Math.min(255, (luma + u * 16525) >> 22));
        data[to + 3] = Math.min(255, alpha >> 19);
      }
    }
    signal?.throwIfAborted();
    budget.checkCpu();
    completed = true;
    return { ...frame, width, height, data };
  } finally {
    budget.releaseMemory(scratchBytes + (completed ? 0 : outputBytes));
  }
}
