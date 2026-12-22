import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export function createMaskfun(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const keys = ["low", "high", "planes", "fill", "sum"];
  const defaults = [10, 10, 15, 0, 10];
  const values = [...defaults];
  let position = 0;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? keys[position++] : option.slice(0, separator);
    const index = keys.indexOf(key ?? "");
    if (index < 0) throw new Error(`maskfun: unsupported option ${key}`);
    const max = index === 2 ? 15 : 65535;
    const value = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "maskfun", {
      min: 0, max, default: defaults[index]!
    });
    if (!Number.isFinite(value) || value < 0 || value > max) throw new Error(`maskfun: ${key} must be between 0 and ${max}`);
    // Integer AVOptions round ties to even.
    values[index] = value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
  }
  const yuv = pixelFormat === "yuv444p";
  if (!yuv && !["gray", "gray8", "gray16le", "gray16be"].includes(pixelFormat ?? "")) {
    throw new Error("maskfun: requires 8-bit or 16-bit grayscale input or yuv444p");
  }
  const low = values[0]!, high = values[1]!, planes = values[2]!, fill = values[3]!, sum = values[4]!;
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    const planeCount = yuv ? 3 : 1;
    let selectedCount = 0;
    for (let plane = 0; plane < planeCount; plane++) if (planes & (1 << plane)) selectedCount++;
    if (!selectedCount) return frame;
    const { width, height } = frame;
    const native = frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height &&
      (yuv ? frame.native.format === 5 : [8, 29, 30].includes(frame.native.format)) ? frame.native : undefined;
    if (!native && (pixelFormat === "gray16le" || pixelFormat === "gray16be")) {
      throw new Error("maskfun: requires retained 16-bit grayscale samples");
    }
    const count = width * height;
    if (yuv && (!native || native.pixels.length !== count * planeCount)) {
      throw new Error("maskfun: requires retained yuv444p samples");
    }
    const highDepth = native && [29, 30].includes(native.format);
    const maximum = highDepth ? 65535 : 255;
    const source = highDepth ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
    const read = (i: number): number => source ? source.getUint16(i * 2, native!.format === 30)
      : native ? native.pixels[i]! : frame.data[i * 4]!;
    for (let plane = 0; plane < planeCount; plane++) budget.recordFrame(width, height);
    let total = 0;
    const limit = sum * count * selectedCount;
    // A larger threshold cannot trigger filling; avoid an unnecessary input pass.
    if (sum <= maximum) {
      for (let plane = 0; plane < planeCount && total < limit; plane++) {
        if (!(planes & (1 << plane))) continue;
        for (let i = 0; i < count; i++) {
          if (i % 4096 === 0) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          }
          total += read(plane * count + i);
          if (total >= limit) break;
        }
      }
    }
    const filled = sum <= maximum && total >= limit;
    const outputBytes = frame.data.byteLength + (native?.pixels.byteLength ?? 0);
    const chunkSize = Math.min(count, 4096);
    // Planar chunk, converted RGBA, and the converter's native/RGBA copies.
    const scratchBytes = yuv ? chunkSize * 14 + 128 : 0;
    let completed = false;
    try {
      budget.allocateMemory(outputBytes + scratchBytes);
      const data = new Uint8Array(frame.data.length);
      const pixels = native ? new Uint8Array(native.pixels.length) : undefined;
      const samples = highDepth && pixels ? new DataView(pixels.buffer) : undefined;
      for (let plane = 0; plane < planeCount; plane++) {
        const selected = planes & (1 << plane);
        for (let i = 0; i < count; i++) {
          if (i % 4096 === 0) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          }
          const offset = plane * count + i;
          const input = read(offset);
          const value = filled ? Math.min(fill, maximum) : !selected ? input : input <= low ? 0 : input > high ? maximum : input;
          if (!yuv) {
            const preview = value === input ? frame.data[i * 4]! : highDepth ? value >> 8 : value;
            data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = preview;
            data[i * 4 + 3] = 255;
          }
          if (samples) samples.setUint16(offset * 2, value, native!.format === 30);
          else if (pixels) pixels[offset] = value;
        }
      }
      if (yuv && native && pixels) {
        const chunkPixels = new Uint8Array(chunkSize * planeCount);
        for (let start = 0; start < count; start += chunkSize) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          const length = Math.min(chunkSize, count - start);
          for (let plane = 0; plane < planeCount; plane++) {
            chunkPixels.set(pixels.subarray(plane * count + start, plane * count + start + length), plane * length);
          }
          const rgba = data.subarray(start * 4, (start + length) * 4);
          const chunk = { ...native, width: length, height: 1, pixels: chunkPixels.subarray(0, length * planeCount), rgba };
          rgba.set(scaleVideoPicture({ width: length, height: 1, data: rgba, native: chunk }, length, 1)!);
        }
      }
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
