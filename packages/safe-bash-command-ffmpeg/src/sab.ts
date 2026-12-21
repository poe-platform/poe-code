import { scaleVideoPicture, type MediaVideoFrame, type MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { smartblur } from "./smartblur.js";

export async function sab(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  if (pixelFormat !== "yuv444p") throw new Error("sab: requires retained YUV444P input");
  const keys = ["lr", "lpfr", "ls", "cr", "cpfr", "cs"];
  const names = ["luma_radius", "luma_pre_filter_radius", "luma_strength", "chroma_radius", "chroma_pre_filter_radius", "chroma_strength"];
  const values = [1, 1, 1, -0.9, -0.9, -0.9];
  let enable: string | undefined;
  for (const [index, option] of (argument ? argument.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? keys[index] : option.slice(0, separator).trim();
    const text = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "enable") { enable = text; continue; }
    const slot = key === undefined ? -1 : Math.max(keys.indexOf(key), names.indexOf(key));
    if (slot < 0) throw new Error(`sab: unsupported option ${key ?? option}`);
    const value = parseFilterExpression(text, "sab", {});
    if (!text || !Number.isFinite(value) || value < (slot < 3 ? 0.1 : -0.9) || value > [4, 2, 100][slot % 3]!) {
      throw new Error(`sab: invalid ${key}`);
    }
    values[slot] = Math.fround(value);
  }
  for (let i = 3; i < 6; i++) if (values[i]! < 0.1) values[i] = values[i - 3]!;
  const output: MediaVideoFrame[] = [];
  for (const [n, frame] of frames.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    if (enable !== undefined && Math.abs(parseFilterExpression(enable, "sab enable", {
      n, t: frame.ptsSeconds, w: frame.width, h: frame.height
    })) < 0.5) { output.push(frame); continue; }
    const native = frame.native;
    const { width, height } = frame;
    if (!native || native.format !== 5 || native.rgba !== frame.data || native.width !== width || native.height !== height) {
      throw new Error("sab: requires retained YUV444P input");
    }
    const retainedBytes = native.pixels.byteLength + frame.data.byteLength;
    // smartblur supplies the same quantized Gaussian prefilter used by sab.
    // Its output is scratch here, and is released after this frame.
    const before = budget.getStats().currentMemoryBytes;
    try {
      const prefiltered = (await smartblur([frame], `lr=${values[1]}:ls=1:cr=${values[4]}:cs=1`, pixelFormat, budget, signal))[0]!;
      const prefilterBytes = budget.getStats().currentMemoryBytes - before;
      budget.allocateMemory(retainedBytes);
      const pixels = new Uint8Array(native.pixels.length);
      for (let plane = 0; plane < 3; plane++) {
        const slot = plane === 0 ? 0 : 3;
        const radius = values[slot]!, strength = values[slot + 2]!;
        const length = Math.floor(radius * 3 + 0.5) | 1;
        const middle = (length - 1) / 2;
        const scratchBytes = length * 8 + length * length * 4 + 512 * 4;
        budget.allocateMemory(scratchBytes);
        try {
          const gaussian = new Float64Array(length);
          let total = 0;
          for (let i = 0; i < length; i++) total += gaussian[i] = Math.exp(-((i - middle) ** 2) / (2 * radius * radius));
          for (let i = 0; i < length; i++) gaussian[i] = gaussian[i]! / total;
          const distance = new Int32Array(length * length);
          for (let y = 0; y < length; y++) for (let x = 0; x < length; x++) {
            distance[y * length + x] = Math.round(gaussian[y]! * gaussian[x]! * 1024);
          }
          const color = new Int32Array(512);
          const colorRadius = ((Math.floor(strength * 5 + 0.5) | 1) - 1) / 2;
          for (let i = 0; i < color.length; i++) {
            const difference = i - 256;
            if (Math.abs(difference) <= colorRadius) color[i] = Math.round(Math.exp(-(difference ** 2) / (2 * strength * strength)) * 4096);
          }
          const offset = plane * width * height;
          const pre = prefiltered.native!.pixels;
          const periodX = Math.max(1, 2 * (width - 1));
          const periodY = Math.max(1, 2 * (height - 1));
          let work = 0;
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            if ((work += length * length) >= 16384) {
              work = 0;
              await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            }
            const index = offset + y * width + x;
            let sum = 0, divisor = 0;
            for (let dy = 0; dy < length; dy++) {
              // Mirror at the first/last sample, including on narrow images.
              const reflectedY = Math.abs(y + dy - middle) % periodY;
              const iy = Math.min(reflectedY, periodY - reflectedY);
              for (let dx = 0; dx < length; dx++) {
                const reflectedX = Math.abs(x + dx - middle) % periodX;
                const ix = Math.min(reflectedX, periodX - reflectedX);
                const neighbor = offset + iy * width + ix;
                const factor = color[256 + pre[index]! - pre[neighbor]!]! * distance[dy * length + dx]!;
                sum += native.pixels[neighbor]! * factor;
                divisor += factor;
              }
            }
            pixels[index] = Math.floor((sum + Math.floor(divisor / 2)) / divisor);
          }
        } finally {
          budget.releaseMemory(scratchBytes);
        }
      }
      const filtered = { ...native, pixels };
      const scratchBytes = retainedBytes + 128;
      budget.allocateMemory(scratchBytes);
      try {
        const data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
        output.push({ ...frame, data, native: { ...filtered, rgba: data } });
      } finally {
        budget.releaseMemory(scratchBytes);
      }
      budget.releaseMemory(prefilterBytes);
    } catch (error) {
      budget.releaseMemory(budget.getStats().currentMemoryBytes - before);
      throw error;
    }
  }
  return output;
}
