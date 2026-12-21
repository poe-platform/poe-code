import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { parseFilterBoolean } from "./filter-boolean.js";

export function createIl(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const modes = [0, 0, 0];
  const swaps = [false, false, false];
  let position = 0;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? ["luma_mode"][position++] : option.slice(0, separator);
    const chroma = key === "c" || key === "chroma_mode" || key === "cs" || key === "chroma_swap";
    const alpha = key === "a" || key === "alpha_mode" || key === "as" || key === "alpha_swap";
    const plane = alpha ? 2 : chroma ? 1 : 0;
    if (key === "ls" || key === "luma_swap" || key === "cs" || key === "chroma_swap" || key === "as" || key === "alpha_swap") {
      swaps[plane] = parseFilterBoolean(option.slice(separator + 1), `il: invalid ${alpha ? "alpha" : chroma ? "chroma" : "luma"}_swap`);
      continue;
    }
    if (key !== "l" && key !== "luma_mode" && !chroma && !alpha) throw new Error(`il: unsupported option ${key}`);
    const value = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "il", {
      none: 0, interleave: 1, i: 1, deinterleave: 2, d: 2, min: 0, max: 2, default: 0
    });
    if (!Number.isFinite(value) || value < 0 || value > 2) throw new Error(`il: ${alpha ? "alpha" : chroma ? "chroma" : "luma"}_mode must be none, interleave or deinterleave`);
    // Round integer AVOptions to nearest even within the 0..2 mode range.
    modes[plane] = value === 0.5 ? 0 : Math.round(value);
  }
  if (!["gray", "gray8", "gray16le", "gray16be", "yuva420p", "yuva444p"].includes(pixelFormat ?? "")) {
    throw new Error("il: requires 8-bit or 16-bit grayscale input or 8-bit planar YUVA");
  }
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    if (modes.every(mode => mode === 0) && !swaps.some(Boolean)) return frame;
    const { width, height } = frame;
    if (height % 2 !== 0) throw new Error("il: requires an even height");
    const native = frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height &&
      [8, 29, 30, 33, 79].includes(frame.native.format) ? frame.native : undefined;
    if (!native && (pixelFormat === "gray16le" || pixelFormat === "gray16be")) {
      throw new Error("il: requires retained 16-bit grayscale samples");
    }
    if (!native && (pixelFormat === "yuva420p" || pixelFormat === "yuva444p")) {
      throw new Error("il: requires retained planar YUVA samples");
    }
    const color = native?.format === 33 || native?.format === 79;
    budget.recordFrame(width, height);
    budget.allocateMemory(frame.data.byteLength + (native?.pixels.byteLength ?? 0));
    const data = color ? undefined : new Uint8Array(frame.data.length);
    const pixels = native ? new Uint8Array(native.pixels.length) : undefined;
    const sampleBytes = native?.format === 29 || native?.format === 30 ? 2 : 1;
    let offset = 0;
    for (let plane = 0; plane < (color ? 4 : 1); plane++) {
      const chroma = color && (plane === 1 || plane === 2);
      const planeWidth = chroma && native?.format === 33 ? Math.ceil(width / 2) : width;
      const planeHeight = chroma && native?.format === 33 ? Math.ceil(height / 2) : height;
      const mode = modes[plane === 3 ? 2 : chroma ? 1 : 0]!;
      const field = swaps[plane === 3 ? 2 : chroma ? 1 : 0] ? 1 : 0;
      if ((mode !== 0 || field !== 0) && planeHeight % 2 !== 0) throw new Error("il: requires an even plane height");
      for (let target = 0; target < planeWidth * planeHeight;) {
        if (target % 4096 === 0) {
          await yieldTurn(signal);
          signal?.throwIfAborted();
          budget.checkCpu();
        }
        const y = Math.floor(target / planeWidth);
        const x = target % planeWidth;
        const sourceRow = mode === 0 ? y ^ field
          : mode === 2 ? (y % (planeHeight / 2)) * 2 + (Math.floor(y / (planeHeight / 2)) + field) % 2
          : Math.floor(y / 2) + ((y + field) % 2) * (planeHeight / 2);
        const count = Math.min(planeWidth - x, 4096 - target % 4096);
        const source = sourceRow * planeWidth + x;
        data?.set(frame.data.subarray(source * 4, (source + count) * 4), target * 4);
        if (native && pixels) {
          pixels.set(native.pixels.subarray(offset + source * sampleBytes, offset + (source + count) * sampleBytes),
            offset + target * sampleBytes);
        }
        target += count;
      }
      offset += planeWidth * planeHeight * sampleBytes;
    }
    if (color && native && pixels) {
      const reordered = { ...native, pixels };
      const rgba = scaleVideoPicture({ ...frame, native: reordered }, width, height)!;
      signal?.throwIfAborted();
      budget.checkCpu();
      return { ...frame, data: rgba, native: { ...reordered, rgba } };
    }
    if (native && pixels) return { ...frame, data: data!, native: { ...native, pixels, rgba: data! } };
    const { native: ignoredNative, ...output } = frame;
    return { ...output, data: data! };
  };
}
