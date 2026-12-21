import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export function createFloodfill(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const keys = ["x", "y", "s0", "s1", "s2", "s3", "d0", "d1", "d2", "d3"];
  const values = keys.map(() => 0);
  let position = 0;
  let enable: string | undefined;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? keys[position++] : option.slice(0, separator);
    const expression = separator < 0 ? option : option.slice(separator + 1);
    if (key === "enable") { enable = expression; continue; }
    const index = keys.indexOf(key ?? "");
    if (index < 0) throw new Error(`floodfill: unsupported option ${key}`);
    const min = index >= 2 && index <= 5 ? -1 : 0;
    const value = parseFilterExpression(expression, "floodfill", { min, max: 65535, default: 0 });
    if (!Number.isFinite(value) || value < min || value > 65535) throw new Error(`floodfill: ${key} must be between ${min} and 65535`);
    // Integer AVOptions round ties to even.
    values[index] = value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
  }
  const rgb = pixelFormat === "gbrap";
  const yuva = pixelFormat === "yuva444p";
  if (!rgb && !yuva && !["gray", "gray8", "gray16le", "gray16be"].includes(pixelFormat ?? "")) {
    throw new Error("floodfill: requires 8-bit or 16-bit grayscale input, yuva444p or gbrap");
  }
  const x = values[0]!, y = values[1]!;
  const channels = rgb ? [1, 2, 0, 3] : yuva ? [0, 1, 2, 3] : [0];
  const registers = new Float64Array(10);
  return async (frame: MediaVideoFrame, n: number): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    const { width, height } = frame;
    if (enable !== undefined) {
      const variables = { n, t: frame.ptsSeconds, w: width, h: height, pos: frame.offset ?? NaN, NAN: NaN, INF: Infinity };
      // FFmpeg evaluates the generic timeline before and during frame dispatch.
      parseFilterExpression(enable, "floodfill enable", variables, undefined, registers);
      if (!(Math.abs(parseFilterExpression(enable, "floodfill enable", variables, undefined, registers)) >= 0.5)) return frame;
    }
    if (x >= width || y >= height) return frame;
    const native = !rgb && frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height &&
      (yuva ? frame.native.format === 79 : [8, 29, 30].includes(frame.native.format)) ? frame.native : undefined;
    if (!native && (pixelFormat === "gray16le" || pixelFormat === "gray16be")) {
      throw new Error("floodfill: requires retained 16-bit grayscale samples");
    }
    if (yuva && (!native || native.pixels.length !== width * height * 4)) {
      throw new Error("floodfill: requires retained yuva444p samples");
    }
    const highDepth = native && [29, 30].includes(native.format);
    const input = highDepth ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
    const seed = y * width + x;
    const count = width * height;
    const seedValues = channels.map(channel => input ? input.getUint16(seed * 2, native!.format === 30)
      : native ? native.pixels[(yuva ? channel * count : 0) + seed]! : frame.data[seed * 4 + channel]!);
    const match = seedValues.map((value, plane) => values[plane + 2] === -1 ? value : values[plane + 2]!);
    const destination = channels.map((_, plane) => values[plane + 6]! & (highDepth ? 65535 : 255));
    if (seedValues.some((value, plane) => value !== match[plane]) || match.every((value, plane) => value === destination[plane])) return frame;
    budget.recordFrame(width, height);
    const outputBytes = frame.data.byteLength + (native?.pixels.byteLength ?? 0);
    // The converter also copies the retained planes and RGBA output into its runtime.
    const scratchBytes = count * Uint32Array.BYTES_PER_ELEMENT + (yuva ? outputBytes + 128 : 0);
    let completed = false;
    try {
      budget.allocateMemory(outputBytes + scratchBytes);
      let data = yuva ? frame.data : frame.data.slice();
      const pixels = native?.pixels.slice();
      const samples = highDepth && pixels ? new DataView(pixels.buffer) : undefined;
      const stack = new Uint32Array(count);
      let size = 0;
      const visit = (i: number): void => {
        for (let plane = 0; plane < channels.length; plane++) {
          const channel = channels[plane]!;
          const value = samples ? samples.getUint16(i * 2, native!.format === 30)
            : pixels ? pixels[(yuva ? channel * count : 0) + i]! : data[i * 4 + channel]!;
          if (value !== match[plane]) return;
        }
        // Mark on insertion, so each pixel occupies the stack at most once.
        for (let plane = 0; plane < channels.length; plane++) {
          const value = destination[plane]!;
          if (samples) samples.setUint16(i * 2, value, native!.format === 30);
          else if (pixels) pixels[(yuva ? plane * count : 0) + i] = value;
          if (rgb) data[i * 4 + channels[plane]!] = value;
          else if (!yuva) {
            const preview = highDepth ? value >> 8 : value;
            data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = preview;
          }
        }
        stack[size++] = i;
      };
      visit(seed);
      let work = 0;
      while (size > 0) {
        if (work++ % 4096 === 0) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
        const i = stack[--size]!;
        const column = i % width;
        if (column > 0) visit(i - 1);
        if (column + 1 < width) visit(i + 1);
        if (i >= width) visit(i - width);
        if (i + width < width * height) visit(i + width);
      }
      if (yuva) data = scaleVideoPicture({ ...frame, native: { ...native!, pixels: pixels! } }, width, height)!;
      signal?.throwIfAborted();
      budget.checkCpu();
      completed = true;
      if (native && pixels) return { ...frame, data, native: { ...native, pixels, rgba: data } };
      const { native: ignoredNative, ...output } = frame;
      return { ...output, data };
    } finally {
      budget.releaseMemory(scratchBytes + (completed ? 0 : outputBytes));
    }
  };
}
