import type { NativeVideoPixels } from "@poe-code/media-codecs";
import type { MediaBudgetTracker } from "./types.js";

function weights(source: number, target: number, precision: number, budget: MediaBudgetTracker) {
  const step = Math.round(source * 65536 / target);
  const size = source === target ? 1 : Math.max(1, Math.min(source - 2, 1 + Math.ceil(4 * Math.max(1, source / target))));
  return Array.from({ length: target }, (_, destination) => {
    if (destination % 1024 === 0) budget.checkCpu();
    const center = (destination + 0.5) * step / 65536 - 0.5;
    const start = Math.trunc(center - (size - 2) / 2);
    const taps = Array.from({ length: size }, (_, tap) => {
      const distance = Math.abs(start + tap - center) * Math.min(1, target / source);
      // swscale's default bicubic kernel: B=0, C=0.6.
      const weight = distance < 1 ? 1 + distance * distance * (1.4 * distance - 2.4)
        : distance < 2 ? 0.6 * (4 + distance * (-8 + distance * (5 - distance))) : 0;
      return { index: Math.max(0, Math.min(source - 1, start + tap)), weight };
    });
    for (let i = taps.length - 1; i > 0; i--) {
      if (taps[i]!.index === taps[i - 1]!.index) {
        taps[i - 1]!.weight += taps[i]!.weight;
        taps.splice(i, 1);
      }
    }
    const sum = taps.reduce((total, tap) => total + tap.weight, 0);
    let error = 0;
    for (const tap of taps) {
      const value = tap.weight / sum * precision + error;
      tap.weight = Math.round(value);
      error = value - tap.weight;
    }
    return taps;
  });
}

/** Keep 8-bit planar luma intact when changing H.264 chroma subsampling. */
export function resampleChroma(source: NativeVideoPixels, width: number, height: number, budget: MediaBudgetTracker) {
  const lumaSize = source.width * source.height;
  const inputWidth = source.format === 5 ? source.width : Math.ceil(source.width / 2);
  const inputHeight = source.format === 0 ? Math.ceil(source.height / 2) : source.height;
  // The encoder already reserves output planes. Account separately for the
  // two coefficient tables (at most nine taps per output coordinate).
  const workingBytes = 192 + (width + height) * (64 + 9 * 48);
  try {
    budget.allocateMemory(workingBytes);
    const horizontal = weights(inputWidth, width, 16384, budget);
    const vertical = weights(inputHeight, height, 4096, budget);
    const verticalTaps = vertical.reduce((max, taps) => Math.max(max,
      taps.reduce((count, tap) => count + Number(tap.weight !== 0), 0)), 0);
    const verticalSize = Math.ceil(verticalTaps / 2) * 2;
    const u = new Uint8Array(width * height);
    const v = new Uint8Array(width * height);
    let work = 0;
    for (const [plane, output] of [u, v].entries()) {
      const offset = lumaSize + plane * inputWidth * inputHeight;
      for (let y = 0; y < height; y++) {
        budget.checkCpu();
        // Match native x86's per-product truncation. The final two luma
        // rows (one row of 4:2:0 chroma) use the scalar rounding path.
        const truncate = verticalTaps > 1 && y < height - (source.height === height ? 2 : 1);
        for (let x = 0; x < width; x++) {
          let value = truncate ? 4 + Math.floor((verticalSize - 1) / 2) : 262144;
          for (const row of vertical[y]!) {
            let horizontalValue = 0;
            for (const tap of horizontal[x]!) {
              if (++work % 1024 === 0) budget.checkCpu();
              horizontalValue += source.pixels[offset + row.index * inputWidth + tap.index]! * tap.weight;
            }
            // swscale carries signed 15-bit samples between its two passes.
            const product = Math.min(32767, Math.floor(horizontalValue / 128)) * row.weight;
            value += truncate ? Math.floor(product / 65536) : product;
          }
          output[y * width + x] = Math.max(0, Math.min(255, Math.floor(value / (truncate ? 8 : 524288))));
        }
      }
    }
    return { y: source.pixels.subarray(0, lumaSize), u, v };
  } finally {
    budget.releaseMemory(workingBytes);
  }
}
