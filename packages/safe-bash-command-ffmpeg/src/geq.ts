import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export function createGeq(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  let expression: string | undefined;
  for (const [index, option] of argument.split(":").entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 && index === 0 ? "lum" : option.slice(0, separator);
    if (key !== "lum" && key !== "lum_expr") throw new Error(`geq: unsupported option ${key}`);
    expression = separator < 0 ? option : option.slice(separator + 1);
  }
  if (!expression) throw new Error("geq: a luminance expression is required");
  if (!["gray", "gray8", "gray16le", "gray16be"].includes(pixelFormat ?? "")) {
    throw new Error("geq: requires 8-bit or 16-bit grayscale input");
  }
  const luminance = expression;
  return async (frame: MediaVideoFrame, n: number): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    const { width, height } = frame;
    const native = frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height &&
      [8, 29, 30].includes(frame.native.format) ? frame.native : undefined;
    if (!native && (pixelFormat === "gray16le" || pixelFormat === "gray16be")) {
      throw new Error("geq: requires retained 16-bit grayscale samples");
    }
    const highDepth = native && native.format !== 8;
    const source = highDepth ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
    const read = (x: number, y: number): number => source ? source.getUint16((y * width + x) * 2, native!.format === 30)
      : native ? native.pixels[y * width + x]! : frame.data[(y * width + x) * 4]!;
    const lookup = (_input: number, _plane: number, x: number, y: number): number => {
      // Native bilinear lookup clips coordinates before computing the fractions.
      x = Math.max(0, Math.min(width - 2, x));
      y = Math.max(0, Math.min(height - 2, y));
      const left = Math.floor(x), top = Math.floor(y);
      const right = Math.min(left + 1, width - 1), bottom = Math.min(top + 1, height - 1);
      const dx = x - left, dy = y - top;
      return (1 - dy) * ((1 - dx) * read(left, top) + dx * read(right, top)) +
        dy * ((1 - dx) * read(left, bottom) + dx * read(right, bottom));
    };
    budget.recordFrame(width, height);
    const bytes = frame.data.byteLength + (native?.pixels.byteLength ?? 0);
    budget.allocateMemory(bytes + 80);
    let retained = false;
    try {
      const registers = new Float64Array(10);
      const data = new Uint8Array(frame.data.length);
      const pixels = native ? new Uint8Array(native.pixels.length) : undefined;
      const samples = highDepth && pixels ? new DataView(pixels.buffer) : undefined;
      const variables = { X: 0, Y: 0, W: width, H: height, N: n, T: frame.ptsSeconds, SW: 1, SH: 1 };
      for (let i = 0; i < width * height; i++) {
        if (i % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        variables.X = i % width;
        variables.Y = Math.floor(i / width);
        const work = parseFilterExpressionSteps(luminance, "geq", variables, undefined, registers,
          undefined, undefined, undefined, lookup, budget);
        let step = work.next();
        while (!step.done) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          step = work.next();
        }
        // Native integer planes truncate and retain the low sample bits.
        const value = Math.trunc(step.value) & (highDepth ? 65535 : 255);
        const preview = highDepth ? value >> 8 : value;
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = preview;
        data[i * 4 + 3] = 255;
        if (samples) samples.setUint16(i * 2, value, native!.format === 30);
        else if (pixels) pixels[i] = value;
      }
      retained = true;
      if (native && pixels) return { ...frame, data, native: { ...native, pixels, rgba: data } };
      const { native: ignoredNative, ...output } = frame;
      return { ...output, data };
    } finally {
      budget.releaseMemory(80 + (retained ? 0 : bytes));
    }
  };
}
