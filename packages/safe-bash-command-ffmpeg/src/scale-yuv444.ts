import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { scaleWeights } from "./scale.js";

export async function scaleYuv444(
  frame: MediaVideoFrame, width: number, height: number, format: "yuv420p" | "yuv422p",
  algorithm: "area" | "bilinear" | "lanczos", budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame | undefined> {
  const source = frame.native;
  if (!source || source.format !== 5 || source.rgba !== frame.data ||
      source.width !== frame.width || source.height !== frame.height) return undefined;
  signal?.throwIfAborted();
  budget.checkCpu();
  const chromaWidth = Math.ceil(width / 2);
  const chromaHeight = format === "yuv420p" ? Math.ceil(height / 2) : height;
  const pixelBytes = width * height + 2 * chromaWidth * chromaHeight;
  const outputBytes = pixelBytes + width * height * 4;
  // One plane's coefficient tables at a time, including JS arrays and tap objects.
  // Six input samples per scaled pixel bounds the largest supported kernel.
  const weightsBytes = 192 + (width + height) * 64 + 48 * (
    width * (1 + Math.ceil(6 * Math.max(1, frame.width / chromaWidth))) +
    height * (1 + Math.ceil(6 * Math.max(1, frame.height / chromaHeight))));
  // The native-to-RGBA converter copies both buffers, with alignment padding.
  const scratchBytes = weightsBytes + outputBytes + 128;
  let completed = false;
  try {
    budget.allocateMemory(outputBytes + scratchBytes);
    const pixels = new Uint8Array(pixelBytes);
    let outputOffset = 0, work = 0;
    for (let plane = 0; plane < 3; plane++) {
      const outputWidth = plane === 0 ? width : chromaWidth;
      const outputHeight = plane === 0 ? height : chromaHeight;
      const inputOffset = plane * frame.width * frame.height;
      const horizontal = scaleWeights(frame.width, outputWidth, algorithm);
      const vertical = scaleWeights(frame.height, outputHeight, algorithm);
      // swscale carries coefficient rounding error across each filter row.
      for (const [weights, precision] of [[horizontal, 16384], [vertical, 4096]] as const) {
        for (const taps of weights) {
          let error = 0;
          for (const tap of taps) {
            const value = tap.weight * precision + error;
            tap.weight = Math.round(value);
            error = value - tap.weight;
          }
        }
      }
      for (let y = 0; y < outputHeight; y++) {
        for (let x = 0; x < outputWidth; x++) {
          let value = 0;
          for (const row of vertical[y]!) {
            let horizontalValue = 0;
            for (const column of horizontal[x]!) {
              if (++work % 1024 === 0) {
                await yieldTurn(signal);
                signal?.throwIfAborted();
                budget.checkCpu();
              }
              horizontalValue += source.pixels[inputOffset + row.index * frame.width + column.index]! * column.weight;
            }
            // Keep signed 15-bit intermediates until the final 8-bit clipping.
            value += Math.min(32767, Math.floor(horizontalValue / 128)) * row.weight;
          }
          pixels[outputOffset + y * outputWidth + x] = Math.max(0, Math.min(255, Math.floor((value + 262144) / 524288)));
        }
      }
      outputOffset += outputWidth * outputHeight;
    }
    signal?.throwIfAborted();
    budget.checkCpu();
    const native = { ...source, width, height, pixels, format: format === "yuv420p" ? 0 : 4 };
    const data = scaleVideoPicture({ ...frame, width, height, native }, width, height)!;
    completed = true;
    return { ...frame, width, height, data, native: { ...native, rgba: data } };
  } finally {
    budget.releaseMemory(scratchBytes + (completed ? 0 : outputBytes));
  }
}
