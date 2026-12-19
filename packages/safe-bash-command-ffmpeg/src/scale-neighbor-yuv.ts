import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function scaleNeighborYuv(
  frame: MediaVideoFrame, width: number, height: number, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame | undefined> {
  const source = frame.native;
  if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
      ![0, 4, 5, 12, 13, 14, 33, 45, 49, 62, 68, 79].includes(source.format)) return undefined;
  signal?.throwIfAborted();
  budget.checkCpu();
  const hsub = [5, 14, 49, 68, 79].includes(source.format) ? 1 : 2;
  const vsub = [0, 12, 33, 45, 62].includes(source.format) ? 2 : 1;
  const sampleBytes = [45, 49, 62, 68].includes(source.format) ? 2 : 1;
  const planes = source.format === 33 || source.format === 79 ? 4 : 3;
  const pixelBytes = (width * height * (planes === 4 ? 2 : 1) +
    2 * Math.ceil(width / hsub) * Math.ceil(height / vsub)) * sampleBytes;
  const outputBytes = pixelBytes + width * height * 4;
  // The RGBA converter temporarily copies both buffers into its runtime, with padding.
  const scratchBytes = outputBytes + 128;
  let completed = false;
  try {
    budget.allocateMemory(outputBytes + scratchBytes);
    const pixels = new Uint8Array(pixelBytes);
    let inputOffset = 0, outputOffset = 0, work = 0;
    for (let plane = 0; plane < planes; plane++) {
      const chroma = plane === 1 || plane === 2;
      const inputWidth = Math.ceil(frame.width / (chroma ? hsub : 1));
      const inputHeight = Math.ceil(frame.height / (chroma ? vsub : 1));
      const outputWidth = Math.ceil(width / (chroma ? hsub : 1));
      const outputHeight = Math.ceil(height / (chroma ? vsub : 1));
      // swscale rounds its per-plane steps to 16.16 fixed point.
      const xStep = Math.round(inputWidth * 65536 / outputWidth);
      const yStep = Math.round(inputHeight * 65536 / outputHeight);
      for (let y = 0; y < outputHeight; y++) {
        const sy = Math.min(inputHeight - 1, Math.floor((y + 0.5) * yStep / 65536));
        for (let x = 0; x < outputWidth; x++) {
          if (++work % 1024 === 0) {
            await yieldTurn(signal);
            signal?.throwIfAborted();
            budget.checkCpu();
          }
          const sx = Math.min(inputWidth - 1, Math.floor((x + 0.5) * xStep / 65536));
          const from = inputOffset + (sy * inputWidth + sx) * sampleBytes;
          const to = outputOffset + (y * outputWidth + x) * sampleBytes;
          pixels[to] = source.pixels[from]!;
          if (sampleBytes === 2) pixels[to + 1] = source.pixels[from + 1]!;
        }
      }
      inputOffset += inputWidth * inputHeight * sampleBytes;
      outputOffset += outputWidth * outputHeight * sampleBytes;
    }
    signal?.throwIfAborted();
    budget.checkCpu();
    const native = { ...source, width, height, pixels };
    const data = scaleVideoPicture({ ...frame, width, height, native }, width, height)!;
    completed = true;
    return { ...frame, width, height, data, native: { ...native, rgba: data } };
  } finally {
    budget.releaseMemory(scratchBytes + (completed ? 0 : outputBytes));
  }
}
