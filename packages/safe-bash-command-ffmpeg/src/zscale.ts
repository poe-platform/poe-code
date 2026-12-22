import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

function weights(source: number, target: number, point: boolean) {
  return Array.from({ length: target }, (_, x) => {
    const center = (x + 0.5) * source / target - 0.5;
    if (point) return [{ index: Math.min(source - 1, Math.floor(center + 0.5)), weight: 1 }];
    // Widen the triangle when reducing, repeating samples beyond either edge.
    const support = Math.max(1, source / target);
    const start = Math.floor(center - support);
    const taps = Array.from({ length: Math.ceil(center + support) - start + 1 }, (_, i) => ({
      index: Math.max(0, Math.min(source - 1, start + i)),
      weight: Math.max(0, 1 - Math.abs(start + i - center) / support)
    }));
    const sum = taps.reduce((total, tap) => total + tap.weight, 0);
    for (const tap of taps) tap.weight /= sum;
    return taps;
  });
}

export async function zscaleFrame(
  frame: MediaVideoFrame, width: number, height: number, point: boolean,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame> {
  signal?.throwIfAborted();
  budget.recordFrame(width, height);
  const source = frame.native;
  if (!source || source.format !== 5 || source.rgba !== frame.data ||
      source.width !== frame.width || source.height !== frame.height) {
    throw new Error("zscale: requires native yuv444p input");
  }
  if (width === frame.width && height === frame.height) return frame;
  const outputBytes = width * height * 7;
  // One reusable intermediate plane, coefficient arrays, and native conversion copies.
  const scratchBytes = width * frame.height * 8 + 192 + (width + height) * 64 + 48 * (
    width * (point ? 1 : Math.ceil(2 * Math.max(1, frame.width / width)) + 2) +
    height * (point ? 1 : Math.ceil(2 * Math.max(1, frame.height / height)) + 2)) + outputBytes + 128;
  let completed = false;
  try {
    budget.allocateMemory(outputBytes + scratchBytes);
    const horizontal = weights(frame.width, width, point);
    const vertical = weights(frame.height, height, point);
    const scratch = new Float64Array(width * frame.height);
    const pixels = new Uint8Array(width * height * 3);
    let work = 0;
    for (let plane = 0; plane < 3; plane++) {
      const inputOffset = plane * frame.width * frame.height;
      for (let y = 0; y < frame.height; y++) {
        for (let x = 0; x < width; x++) {
          let value = 0;
          for (const tap of horizontal[x]!) {
            if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            value += source.pixels[inputOffset + y * frame.width + tap.index]! * tap.weight;
          }
          scratch[y * width + x] = value;
        }
      }
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let value = 0;
          for (const tap of vertical[y]!) {
            if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            value += scratch[tap.index * width + x]! * tap.weight;
          }
          // zimg retains fractional intermediates and rounds ties to even at output.
          const floor = Math.floor(value);
          const rounded = value - floor === 0.5 ? floor + floor % 2 : Math.round(value);
          pixels[plane * width * height + y * width + x] = Math.max(0, Math.min(255, rounded));
        }
      }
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
