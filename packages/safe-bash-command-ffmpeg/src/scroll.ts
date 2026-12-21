import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export function createScroll(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const values = [0, 0, 0, 0];
  let position = 0;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? ["horizontal", "vertical", "hpos", "vpos"][position++] : option.slice(0, separator);
    const index = key === "horizontal" || key === "h" ? 0 : key === "vertical" || key === "v" ? 1
      : key === "hpos" ? 2 : key === "vpos" ? 3 : -1;
    if (index < 0) throw new Error(`scroll: unsupported option ${key}`);
    const min = index < 2 ? -1 : 0;
    const value = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "scroll", { min, max: 1, default: 0 });
    if (!Number.isFinite(value) || value < min || value > 1) throw new Error(`scroll: ${key} must be between ${min} and 1`);
    values[index] = Math.fround(value);
  }
  if (!["gray", "gray8", "gray16le", "gray16be", "yuv420p"].includes(pixelFormat ?? "")) {
    throw new Error("scroll: requires 8-bit or 16-bit grayscale input or YUV420P");
  }
  const yuv = pixelFormat === "yuv420p";
  let horizontal: number | undefined;
  let vertical: number | undefined;
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    const { width, height } = frame;
    const native = frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height &&
      (yuv ? frame.native.format === 0 : [8, 29, 30].includes(frame.native.format)) ? frame.native : undefined;
    if (!native && (pixelFormat === "gray16le" || pixelFormat === "gray16be")) {
      throw new Error("scroll: requires retained 16-bit grayscale samples");
    }
    if (yuv && (!native || native.pixels.length !== width * height + 2 * Math.ceil(width / 2) * Math.ceil(height / 2))) {
      throw new Error("scroll: requires retained YUV420P planes");
    }
    // FFmpeg retains float32 pixel positions and truncates only after wrapping.
    horizontal = Math.fround((horizontal ?? Math.fround(Math.fround(1 - values[2]!) * width)) % width);
    vertical = Math.fround((vertical ?? Math.fround(Math.fround(1 - values[3]!) * height)) % height);
    const xOffset = (Math.trunc(horizontal) + width) % width;
    const yOffset = (Math.trunc(vertical) + height) % height;
    horizontal = Math.fround(horizontal + Math.fround(values[0]! * width));
    vertical = Math.fround(vertical + Math.fround(values[1]! * height));
    budget.recordFrame(width, height);
    if (xOffset === 0 && yOffset === 0) return frame;
    const outputBytes = frame.data.byteLength + (native?.pixels.byteLength ?? 0);
    // The YUV converter copies the planes and RGBA output into its runtime.
    const scratchBytes = yuv ? outputBytes + 128 : 0;
    let completed = false;
    try {
      budget.allocateMemory(outputBytes + scratchBytes);
      let data = yuv ? frame.data : new Uint8Array(frame.data.length);
      const pixels = native ? new Uint8Array(native.pixels.length) : undefined;
      const sampleBytes = yuv || native?.format === 8 ? 1 : 2;
      let planeOffset = 0;
      for (let plane = 0; plane < (yuv ? 3 : 1); plane++) {
        const divisor = plane === 0 ? 1 : 2;
        const planeWidth = Math.ceil(width / divisor);
        const planeHeight = Math.ceil(height / divisor);
        // Round the normalized luma offset upward before wrapping in each chroma plane.
        const dx = Math.ceil(xOffset / divisor) % planeWidth;
        const dy = Math.ceil(yOffset / divisor) % planeHeight;
        for (let i = 0; i < planeWidth * planeHeight; i++) {
          if (i % 4096 === 0) {
            await yieldTurn(signal);
            signal?.throwIfAborted();
            budget.checkCpu();
          }
          const source = ((Math.floor(i / planeWidth) + dy) % planeHeight) * planeWidth + (i % planeWidth + dx) % planeWidth;
          if (!yuv) {
            for (let channel = 0; channel < 4; channel++) data[i * 4 + channel] = frame.data[source * 4 + channel]!;
          }
          if (native && pixels) {
            for (let byte = 0; byte < sampleBytes; byte++) {
              pixels[planeOffset + i * sampleBytes + byte] = native.pixels[planeOffset + source * sampleBytes + byte]!;
            }
          }
        }
        planeOffset += planeWidth * planeHeight * sampleBytes;
      }
      signal?.throwIfAborted();
      budget.checkCpu();
      if (native && pixels) {
        const filtered = { ...native, pixels };
        if (yuv) data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
        signal?.throwIfAborted();
        budget.checkCpu();
        completed = true;
        return { ...frame, data, native: { ...filtered, rgba: data } };
      }
      const { native: ignoredNative, ...output } = frame;
      completed = true;
      return { ...output, data };
    } finally {
      budget.releaseMemory(scratchBytes + (completed ? 0 : outputBytes));
    }
  };
}
