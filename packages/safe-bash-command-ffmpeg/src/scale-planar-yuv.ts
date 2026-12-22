import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { scaleWeights } from "./scale.js";

export async function scalePlanarYuv(
  frame: MediaVideoFrame, width: number, height: number, format: "yuv420p" | "yuv422p" | "yuv444p",
  algorithm: "bicubic" | "area" | "bilinear" | "lanczos", budget: MediaBudgetTracker, signal?: AbortSignal,
  outputRange = frame.native?.fullRange ?? 0
): Promise<MediaVideoFrame | undefined> {
  const source = frame.native;
  if (source && ((source.format !== 5 && !(source.format === 0 && format === "yuv420p" && algorithm === "bicubic")) || source.rgba !== frame.data ||
      source.width !== frame.width || source.height !== frame.height)) return undefined;
  if (!source && (format !== "yuv444p" || algorithm !== "bicubic")) return undefined;
  signal?.throwIfAborted();
  budget.checkCpu();
  const chromaWidth = format === "yuv444p" ? width : Math.ceil(width / 2);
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
    let inputOffset = 0, outputOffset = 0, work = 0;
    for (let plane = 0; plane < 3; plane++) {
      const outputWidth = plane === 0 ? width : chromaWidth;
      const outputHeight = plane === 0 ? height : chromaHeight;
      const inputWidth = plane === 0 || source?.format !== 0 ? frame.width : Math.ceil(frame.width / 2);
      const inputHeight = plane === 0 || source?.format !== 0 ? frame.height : Math.ceil(frame.height / 2);
      // swscale stores the default cubic parameter with 24 fractional bits.
      const c = Math.trunc(0.6 * 2 ** 24) / 2 ** 24;
      const horizontal = scaleWeights(inputWidth, outputWidth, algorithm, 0, c);
      const vertical = scaleWeights(inputHeight, outputHeight, algorithm, 0, c);
      // swscale carries coefficient rounding error across each filter row.
      for (const [weights, precision] of [[horizontal, 16384], [vertical, 4096]] as const) {
        for (const taps of weights) {
          // Edge samples share one coefficient in swscale's planar kernel.
          if (format === "yuv444p" || source?.format === 0) {
            for (let i = taps.length - 1; i > 0; i--) {
              if (taps[i]!.index === taps[i - 1]!.index) {
                taps[i - 1]!.weight += taps[i]!.weight;
                taps.splice(i, 1);
              }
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
      const verticalTaps = vertical.reduce((max, taps) => Math.max(max,
        taps.reduce((count, tap) => count + Number(tap.weight !== 0), 0)), 0);
      const verticalSize = verticalTaps === 1 ? 1 : Math.ceil(verticalTaps / 2) * 2;
      for (let y = 0; y < outputHeight; y++) {
        // FFmpeg's default x86 planar kernel truncates each vertical product.
        // Its last two luma rows and single-tap filters use full-precision rounding.
        // RGB conversion uses the portable scalar kernel's rounding throughout.
        const tailRows = source?.format === 0 && plane > 0 ? 1 : 2;
        const truncate = source && (format === "yuv444p" || source.format === 0) && verticalSize > 1 && y < outputHeight - tailRows;
        for (let x = 0; x < outputWidth; x++) {
          let value = truncate ? 4 + Math.floor((verticalSize - 1) / 2) : 262144;
          for (const row of vertical[y]!) {
            let horizontalValue = 0;
            for (const column of horizontal[x]!) {
              if (++work % 1024 === 0) {
                await yieldTurn(signal);
                signal?.throwIfAborted();
                budget.checkCpu();
              }
              const index = row.index * inputWidth + column.index;
              let sample: number;
              if (source) sample = source.pixels[inputOffset + index]!;
              else {
                // Convert packed RGB to swscale's 14-bit limited-range YUV
                // before filtering; an 8-bit RGB resize clips cubic overshoot.
                const r = frame.data[index * 4]!, g = frame.data[index * 4 + 1]!, b = frame.data[index * 4 + 2]!;
                sample = (plane === 0 ? 8414 * r + 16519 * g + 3208 * b + 524544
                  : plane === 1 ? -4865 * r - 9528 * g + 14392 * b + 4194560
                    : 14392 * r - 12061 * g - 2332 * b + 4194560) >> 9;
              }
              horizontalValue += sample * column.weight;
            }
            // Keep signed 15-bit intermediates until the final 8-bit clipping.
            let sample = Math.min(32767, Math.floor(horizontalValue / (source ? 128 : 8192)));
            // swscale converts range at 15-bit precision between the two passes.
            if ((source?.fullRange ?? 0) !== outputRange) {
              sample = outputRange
                ? plane === 0 ? (Math.min(sample, 30189) * 19077 - 39057361) >> 14
                  : (Math.min(sample, 30775) * 4663 - 9289992) >> 12
                : plane === 0 ? (sample * 14071 + 33561947) >> 14
                  : (sample * 1799 + 4081085) >> 11;
            }
            const product = sample * row.weight;
            value += truncate ? Math.floor(product / 65536) : product;
          }
          pixels[outputOffset + y * outputWidth + x] = Math.max(0, Math.min(255, Math.floor(value / (truncate ? 8 : 524288))));
        }
      }
      inputOffset += inputWidth * inputHeight;
      outputOffset += outputWidth * outputHeight;
    }
    signal?.throwIfAborted();
    budget.checkCpu();
    const native = { ...source, rgba: frame.data, colorspace: source?.colorspace ?? 5, width, height, pixels, fullRange: outputRange, format: format === "yuv420p" ? 0 : format === "yuv422p" ? 4 : 5 };
    const data = scaleVideoPicture({ ...frame, width, height, native }, width, height)!;
    completed = true;
    return { ...frame, width, height, data, native: { ...native, rgba: data } };
  } finally {
    budget.releaseMemory(scratchBytes + (completed ? 0 : outputBytes));
  }
}
