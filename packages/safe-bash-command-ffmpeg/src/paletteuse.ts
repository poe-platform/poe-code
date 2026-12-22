import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import { writePaletteTree } from "./paletteuse-tree.js";

function linear(value: number): number {
  const normalized = Math.max(0, Math.min(255, value)) / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function oklab(data: Uint8Array, offset: number, target: Float64Array, at: number, delta = 0): void {
  const r = linear(data[offset]! + delta), g = linear(data[offset + 1]! + delta), b = linear(data[offset + 2]! + delta);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  target[at] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  target[at + 1] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  target[at + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
}

export async function paletteuse(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal,
  writeReport?: (file: string, text: string) => Promise<void>
): Promise<MediaVideoFrame[]> {
  let update = false, dither = "sierra2_4a", alphaThreshold = 128, scale = 2, rectangle = false;
  let debugFile: string | undefined;
  for (const [index, part] of (argument ? argument.split(":") : []).entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 && index === 0 ? "dither" : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "dither") dither = value;
    else if (key === "alpha_threshold") {
      alphaThreshold = Number(value);
      if (!value || !Number.isInteger(alphaThreshold) || alphaThreshold < 0 || alphaThreshold > 255) {
        throw new Error("paletteuse: invalid alpha_threshold");
      }
    }
    else if (key === "new") update = parseFilterBoolean(value, "paletteuse: invalid new");
    else if (key === "bayer_scale") {
      scale = Number(value);
      if (!value || !Number.isInteger(scale) || scale < 0 || scale > 5) throw new Error("paletteuse: invalid bayer_scale");
    } else if (key === "diff_mode" && ["none", "0", "rectangle", "1"].includes(value)) {
      rectangle = value === "rectangle" || value === "1";
    } else if (key === "debug_kdtree") {
      if (!value) throw new Error("paletteuse: debug_kdtree must not be empty");
      debugFile = value;
    } else throw new Error("paletteuse: unsupported option");
  }
  if (!["none", "0", "bayer", "1"].includes(dither)) throw new Error("paletteuse: supported dither modes are bayer and none");
  if (main.length && !reference.length) throw new Error("paletteuse: requires a palette frame");
  if (debugFile !== undefined && !writeReport) throw new Error("paletteuse: debug_kdtree requires a report writer");
  const output: MediaVideoFrame[] = [];
  // One fixed-size palette in Oklab plus one reusable pixel, without a growing color cache.
  const scratchBytes = (256 * 3 + 3) * Float64Array.BYTES_PER_ELEMENT;
  let retainedBytes = 0, paletteIndex = 0, transparent = -1;
  let previous: MediaVideoFrame | undefined;
  try {
    budget.allocateMemory(scratchBytes);
    const colors = new Float64Array(256 * 3 + 3);
    for (const [index, frame] of main.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (update) while (reference[paletteIndex + 1] && reference[paletteIndex + 1]!.ptsSeconds <= frame.ptsSeconds + 1e-9) {
        paletteIndex++;
        if (paletteIndex % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      const palette = reference[paletteIndex]!;
      if (palette.ptsSeconds > frame.ptsSeconds + 1e-9) throw new Error("paletteuse: palette must start no later than the main input");
      if (palette.width * palette.height !== 256 || palette.data.length !== 1024) {
        throw new Error("paletteuse: palette must contain exactly 256 colors");
      }
      if (frame.data.length !== frame.width * frame.height * 4) throw new Error("paletteuse: invalid RGBA frame");
      const paletteChanged = previous !== palette;
      if (paletteChanged) {
        transparent = -1;
        for (let color = 0; color < 256; color++) {
          oklab(palette.data, color * 4, colors, color * 3);
          if (palette.data[color * 4 + 3]! < alphaThreshold) transparent = color;
        }
        previous = palette;
        if (debugFile !== undefined) await writePaletteTree(palette.data, transparent, debugFile, budget, writeReport!, signal);
      }
      budget.recordFrame(frame.width, frame.height);
      retainedBytes += frame.data.length;
      budget.allocateMemory(frame.data.length);
      const data = new Uint8Array(frame.data.length);
      const prior = main[index - 1];
      let left = 0, top = 0, right = frame.width - 1, bottom = frame.height - 1;
      if (rectangle && !paletteChanged && prior?.width === frame.width && prior.height === frame.height) {
        data.set(output[index - 1]!.data);
        left = frame.width; top = frame.height; right = bottom = -1;
        for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
          if (pixel % 128 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const offset = pixel * 4;
          if (frame.data[offset] === prior.data[offset] && frame.data[offset + 1] === prior.data[offset + 1] &&
              frame.data[offset + 2] === prior.data[offset + 2] && frame.data[offset + 3] === prior.data[offset + 3]) continue;
          const x = pixel % frame.width, y = Math.floor(pixel / frame.width);
          left = Math.min(left, x); right = Math.max(right, x);
          top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
      }
      let work = 0;
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          const offset = (y * frame.width + x) * 4;
          let match = transparent;
          if (frame.data[offset + 3]! >= alphaThreshold || transparent < 0) {
            // Use absolute coordinates even when processing only a changed rectangle.
            const p = (y & 7) * 8 + (x & 7), q = p ^ (p >> 3);
            const pattern = (p & 4) >> 2 | (q & 4) >> 1 | (p & 2) << 1 | (q & 2) << 2 | (p & 1) << 4 | (q & 1) << 5;
            const delta = dither === "bayer" || dither === "1" ? (pattern >> scale) - (1 << (5 - scale)) : 0;
            oklab(frame.data, offset, colors, 768, delta);
            let distance = Infinity;
            for (let color = 0; color < 256; color++) {
              if (palette.data[color * 4 + 3]! >= alphaThreshold) {
                const at = color * 3;
                const delta = (colors[768]! - colors[at]!) ** 2 +
                  (colors[769]! - colors[at + 1]!) ** 2 + (colors[770]! - colors[at + 2]!) ** 2;
                if (delta < distance) { distance = delta; match = color; }
              }
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            }
          }
          for (let component = 0; component < 4; component++) data[offset + component] = palette.data[match * 4 + component]!;
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        }
      }
      const mapped = { ...frame, data };
      delete mapped.native;
      output.push(mapped);
    }
    retainedBytes = 0;
    return output;
  } finally { budget.releaseMemory(scratchBytes + retainedBytes); }
}
