import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { formatYuv } from "./format-yuv.js";
import { parseFilterExpression, parseFilterExpressionSteps } from "./filter-expression.js";
import { compileFilterExpressionSteps, type FilterExpression } from "./filter-expression-syntax.js";

export async function fftfilt(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const expressionBytes = argument.length * 256 + 1024;
  let retained = 0;
  try {
    budget.allocateMemory(expressionBytes);
    const dc = [0, 0, 0];
    const weights: (string | undefined)[] = ["1", undefined, undefined];
    let evaluation = 0;
    const keys = ["dc_Y", "dc_U", "dc_V", "weight_Y", "weight_U", "weight_V", "eval"];
    let position = 0;
    for (const part of argument ? argument.split(":") : []) {
      const separator = part.indexOf("=");
      const key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
      const index = keys.indexOf(key ?? "");
      if (index < 0) throw new Error(`fftfilt: unsupported option ${key}`);
      if (separator >= 0) position = index + 1;
      const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
      if (!text) throw new Error(`fftfilt: invalid ${key}`);
      if (index >= 3 && index < 6) { weights[index - 3] = text; continue; }
      const value = parseFilterExpression(text, "fftfilt", index === 6 ? { init: 0, frame: 1 } : {});
      if (!text || !Number.isFinite(value)) throw new Error(`fftfilt: invalid ${key}`);
      if (index < 3) {
        if (value < 0 || value > 1000) throw new RangeError(`fftfilt: invalid ${key}`);
        dc[index] = Math.round(value);
      } else {
        if (value !== 0 && value !== 1) throw new Error("fftfilt: invalid eval");
        evaluation = value;
      }
    }
    // FFmpeg uses zero-valued chroma offsets as defaults, even when explicit.
    if (!dc[1] && !dc[2]) dc[1] = dc[2] = dc[0]!;
    else { dc[1] ||= dc[2]!; dc[2] ||= dc[1]!; }

    if (weights[1] === undefined && weights[2] === undefined) weights[1] = weights[2] = weights[0];
    else { weights[1] ??= weights[2]; weights[2] ??= weights[1]; }

    const compiled: FilterExpression[] = [];
    for (const weight of weights) {
      const work = compileFilterExpressionSteps(weight!, "fftfilt");
      let step;
      do {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        step = work.next();
      } while (!step.done);
      compiled.push(step.value);
    }
    const gains = [1, 1, 1];
    const output: MediaVideoFrame[] = [];
    for (const [index, frame] of frames.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const gbr = pixelFormat === "gbrp";
      const native = gbr ? undefined : frame.native, { width, height } = frame;
      if (index === 0 || evaluation) {
        for (let plane = 0; plane < 3; plane++) {
          const work = parseFilterExpressionSteps(compiled[plane]!, "fftfilt", { N: index });
          let step;
          do {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            step = work.next();
          } while (!step.done);
          if (!Number.isFinite(step.value)) throw new Error(`fftfilt: invalid ${keys[plane + 3]}`);
          gains[plane] = step.value;
        }
      }
      const size = width * height, planes = native?.format === 8 ? 1 : 3;
      if (gbr ? frame.data.length !== size * 4 : !native || native.rgba !== frame.data || native.width !== width || native.height !== height ||
        ![5, 8].includes(native.format) || native.pixels.length !== size * planes) {
        throw new Error("fftfilt: requires GBRP or retained 8-bit gray or YUV444P input");
      }
      budget.recordFrame(width, height);
      const bytes = size * (planes + 4);
      retained += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(size * planes), data = new Uint8Array(size * 4);
      // Constant spectrum weights plus DC are a per-sample gain and offset.
      // Bound both the pixel loop and native conversion, with no FFT workspace.
      const chunkSize = Math.min(size, 4096);
      // GBR conversion retains three YUV planes and its RGBA preview per chunk.
      const scratch = chunkSize * (2 * planes + 8 + (gbr ? 7 : 0)) + 128;
      const layout = native ?? { width, height, format: 5, colorspace: 5, fullRange: 0 };
      try {
        budget.allocateMemory(scratch);
        const chunkPixels = new Uint8Array(chunkSize * planes);
        for (let start = 0; start < size; start += chunkSize) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          const count = Math.min(chunkSize, size - start);
          const converted = gbr ? await formatYuv({
            width: count, height: 1, data: frame.data.subarray(start * 4, (start + count) * 4),
            ptsSeconds: frame.ptsSeconds, durationSeconds: frame.durationSeconds, keyframe: frame.keyframe
          }, "yuv444p", signal) : undefined;
          budget.checkCpu();
          for (let plane = 0; plane < planes; plane++) for (let i = 0; i < count; i++) {
            const offset = plane * size + start + i;
            const sample = converted ? converted.native!.pixels[plane * count + i]! : native!.pixels[offset]!;
            const scaled = Math.fround(sample * gains[plane]! + dc[plane]!);
            // FFmpeg uses lrintf: round to nearest, with ties to even.
            const rounded = scaled % 1 === 0.5 ? 2 * Math.round(scaled / 2) : Math.round(scaled);
            const value = Math.max(0, Math.min(255, rounded));
            pixels[offset] = value;
            chunkPixels[plane * count + i] = value;
          }
          const rgba = data.subarray(start * 4, (start + count) * 4);
          const chunk = { ...layout, width: count, height: 1, rgba, pixels: chunkPixels.subarray(0, count * planes) };
          rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native: chunk }, count, 1)!);
        }
      } finally { budget.releaseMemory(scratch); }
      output.push({ ...frame, data, native: { ...layout, pixels, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(retained + expressionBytes); }
}
