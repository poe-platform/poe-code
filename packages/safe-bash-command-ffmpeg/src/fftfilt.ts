import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function fftfilt(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const dc = [0, 0, 0];
  const weights: (number | undefined)[] = [1, undefined, undefined];
  const keys = ["dc_Y", "dc_U", "dc_V", "weight_Y", "weight_U", "weight_V", "eval"];
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    const index = keys.indexOf(key ?? "");
    if (index < 0) throw new Error(`fftfilt: unsupported option ${key}`);
    if (separator >= 0) position = index + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const value = index >= 3 && index < 6 ? Number(text)
      : parseFilterExpression(text, "fftfilt", index === 6 ? { init: 0, frame: 1 } : {});
    if (!text || !Number.isFinite(value)) throw new Error(`fftfilt: invalid ${key}`);
    if (index < 3) {
      if (value < 0 || value > 1000) throw new RangeError(`fftfilt: invalid ${key}`);
      dc[index] = Math.round(value);
    } else if (index < 6) {
      weights[index - 3] = value;
    } else if (value !== 0 && value !== 1) throw new Error("fftfilt: invalid eval");
  }
  // FFmpeg uses zero-valued chroma offsets as defaults, even when explicit.
  if (!dc[1] && !dc[2]) dc[1] = dc[2] = dc[0]!;
  else { dc[1] ||= dc[2]!; dc[2] ||= dc[1]!; }

  if (weights[1] === undefined && weights[2] === undefined) weights[1] = weights[2] = weights[0];
  else { weights[1] ??= weights[2]; weights[2] ??= weights[1]; }

  const output: MediaVideoFrame[] = [];
  let retained = 0;
  try {
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const native = frame.native, { width, height } = frame;
      const size = width * height, planes = native?.format === 8 ? 1 : 3;
      if (!native || native.rgba !== frame.data || native.width !== width || native.height !== height ||
        ![5, 8].includes(native.format) || native.pixels.length !== size * planes) {
        throw new Error("fftfilt: requires retained 8-bit gray or YUV444P input");
      }
      budget.recordFrame(width, height);
      const bytes = size * (planes + 4);
      retained += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(size * planes), data = new Uint8Array(size * 4);
      // Constant spectrum weights plus DC are a per-sample gain and offset.
      // Bound both the pixel loop and native conversion, with no FFT workspace.
      const chunkSize = Math.min(size, 4096);
      const scratch = chunkSize * (2 * planes + 8) + 128;
      try {
        budget.allocateMemory(scratch);
        const chunkPixels = new Uint8Array(chunkSize * planes);
        for (let start = 0; start < size; start += chunkSize) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          const count = Math.min(chunkSize, size - start);
          for (let plane = 0; plane < planes; plane++) for (let i = 0; i < count; i++) {
            const offset = plane * size + start + i;
            const scaled = Math.fround(native.pixels[offset]! * weights[plane]! + dc[plane]!);
            // FFmpeg uses lrintf: round to nearest, with ties to even.
            const rounded = scaled % 1 === 0.5 ? 2 * Math.round(scaled / 2) : Math.round(scaled);
            const value = Math.max(0, Math.min(255, rounded));
            pixels[offset] = value;
            chunkPixels[plane * count + i] = value;
          }
          const rgba = data.subarray(start * 4, (start + count) * 4);
          const chunk = { ...native, width: count, height: 1, rgba, pixels: chunkPixels.subarray(0, count * planes) };
          rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native: chunk }, count, 1)!);
        }
      } finally { budget.releaseMemory(scratch); }
      output.push({ ...frame, data, native: { ...native, pixels, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(retained); }
}
