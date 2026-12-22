import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseColorRgba } from "./ffmpeg-colors.js";
import { parseFilterExpression } from "./filter-expression.js";

export async function thistogram(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let width = 0, slide = 1, components = 7, envelope = false;
  let color = parseColorRgba("gold");
  for (const option of argument ? argument.split(":") : []) {
    const equal = option.indexOf("=");
    const key = option.slice(0, equal), text = option.slice(equal + 1);
    if (equal < 0 || !text) throw new Error("thistogram: requires named options");
    if (key === "ecolor" || key === "ec") { color = parseColorRgba(text); continue; }
    if (key === "envelope" || key === "e") {
      if (!["0", "1", "true", "false", "yes", "no", "on", "off"].includes(text)) {
        throw new Error("thistogram: envelope must be a boolean");
      }
      envelope = ["1", "true", "yes", "on"].includes(text);
      continue;
    }
    if (!["width", "w", "slide", "components", "c"].includes(key)) {
      throw new Error(`thistogram: unsupported option ${key}`);
    }
    const value = parseFilterExpression(text, "thistogram", { picture: 4 });
    const maximum = key === "width" || key === "w" ? 8192 : key === "slide" ? 4 : 15;
    if (!Number.isFinite(value) || value < 0 || value > maximum) throw new Error(`thistogram: invalid ${key}`);
    const rounded = value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
    if (key === "width" || key === "w") width = rounded;
    else if (key === "slide") slide = rounded;
    else components = rounded;
  }
  if (slide !== 4 || components !== 1 || pixelFormat !== "gbrp") {
    throw new Error("thistogram: requires slide=picture, components=1 and GBRP input");
  }
  width ||= frames[0]?.width ?? 1;
  const size = width * 256;
  const output: MediaVideoFrame[] = [];
  let reserved = 0;
  try {
    signal?.throwIfAborted(); budget.checkCpu();
    reserved += 256 * 4;
    budget.allocateMemory(256 * 4);
    const bins = new Uint32Array(256);
    for (let start = 0; start < frames.length; start += width) {
      budget.recordFrame(width, 256);
      reserved += size * 4;
      budget.allocateMemory(size * 4);
      const data = new Uint8Array(size * 4);
      for (let pixel = 0; pixel < size; pixel++) {
        if (pixel % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
        data[pixel * 4 + 3] = 255;
      }
      const count = Math.min(width, frames.length - start);
      for (let x = 0; x < count; x++) {
        const frame = frames[start + x]!;
        if (frame.data.length !== frame.width * frame.height * 4 || !frame.data.length) {
          throw new Error("thistogram: invalid GBRP frame");
        }
        bins.fill(0);
        let maximum = 0, minimumBin = 255, maximumBin = 0;
        // Eight-bit GBRP samples are preserved exactly in the RGBA raster.
        // Component bit 1 selects red, the third native plane.
        for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
          if (pixel % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          const value = frame.data[pixel * 4]!;
          maximum = Math.max(maximum, ++bins[value]!);
          minimumBin = Math.min(minimumBin, value);
          maximumBin = Math.max(maximumBin, value);
        }
        for (const [plane, channel] of [1, 2, 0].entries()) {
          await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
          for (let value = 0; value < 256; value++) {
            const intensity = Math.fround(255 * bins[value]! / maximum);
            const scaled = intensity % 1 === 0.5 ? 2 * Math.round(intensity / 2) : Math.round(intensity);
            const extreme = envelope && (value === minimumBin || value === maximumBin);
            data[((255 - value) * width + x) * 4 + channel] = extreme ? color[plane]! : plane === 2 ? scaled : 0;
          }
        }
      }
      // Picture mode emits only completed canvases, using the last input's timing.
      if (count === width) {
        const frame = frames[start + count - 1]!;
        output.push({ width, height: 256, data, ptsSeconds: frame.ptsSeconds,
          durationSeconds: frame.durationSeconds, keyframe: frame.keyframe });
      } else {
        budget.releaseMemory(size * 4);
        reserved -= size * 4;
      }
    }
    reserved -= output.length * size * 4;
    return output;
  } finally {
    budget.releaseMemory(reserved);
  }
}
