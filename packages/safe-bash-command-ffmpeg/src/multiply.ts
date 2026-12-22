import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function multiply(
  main: MediaVideoFrame[], reference: MediaVideoFrame[],
  argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { scale: 1, offset: 0.5, planes: 15 };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["scale", "offset", "planes"][index] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key !== "scale" && key !== "offset" && key !== "planes") throw new Error(`multiply: unsupported option ${key}`);
    const value = Number(text);
    if (!text || !Number.isFinite(value) || value < (key === "offset" ? -1 : 0) ||
        value > (key === "scale" ? 9 : key === "offset" ? 1 : 15) || key === "planes" && !Number.isInteger(value)) {
      throw new Error(`multiply: invalid ${key}`);
    }
    options[key] = key === "planes" ? value : Math.fround(value);
  }
  if (main.length !== reference.length) throw new Error("multiply: inputs must have matching frame counts");
  const output: MediaVideoFrame[] = [];
  let retained = 0;
  try {
    for (const [index, frame] of main.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const other = reference[index]!;
      const { width, height } = frame;
      const size = width * height;
      if (width !== other.width || height !== other.height) throw new Error("multiply: inputs must have matching dimensions");
      if (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("multiply: inputs must have matching timestamps and frame durations");
      }
      if ([frame, other].some(input => input.native?.format !== 175 || input.native.rgba !== input.data ||
          input.native.width !== width || input.native.height !== height || input.native.pixels.length !== size * 12)) {
        throw new Error("multiply: requires matching native gbrpf32le inputs");
      }
      const native = frame.native!, comparison = other.native!;
      budget.recordFrame(width, height);
      retained += size * 16;
      budget.allocateMemory(size * 16);
      const pixels = new Uint8Array(size * 12), data = new Uint8Array(size * 4);
      const source = new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength);
      const referenceView = new DataView(comparison.pixels.buffer, comparison.pixels.byteOffset, comparison.pixels.byteLength);
      const result = new DataView(pixels.buffer);
      for (let plane = 0; plane < 3; plane++) {
        const selected = options.planes & (1 << plane);
        for (let pixel = 0; pixel < size; pixel++) {
          if (pixel % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const position = (plane * size + pixel) * 4;
          if (selected) {
            const factor = Math.fround(referenceView.getFloat32(position, true) + options.offset);
            result.setFloat32(position, Math.fround(source.getFloat32(position, true) * factor) * options.scale, true);
          } else result.setUint32(position, referenceView.getUint32(position, true), true);
        }
      }
      // Retain exact float planes; convert only bounded chunks for the RGBA preview.
      const chunkSize = Math.min(size, 4096), scratch = chunkSize * 32 + 128;
      try {
        budget.allocateMemory(scratch);
        const chunkPixels = new Uint8Array(chunkSize * 12);
        for (let start = 0; start < size; start += chunkSize) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          const count = Math.min(chunkSize, size - start);
          for (let plane = 0; plane < 3; plane++) {
            chunkPixels.set(pixels.subarray((plane * size + start) * 4, (plane * size + start + count) * 4), plane * count * 4);
          }
          const rgba = data.subarray(start * 4, (start + count) * 4);
          const chunk = { ...native, width: count, height: 1, pixels: chunkPixels.subarray(0, count * 12), rgba };
          rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native: chunk }, count, 1)!);
          signal?.throwIfAborted(); budget.checkCpu();
        }
      } finally { budget.releaseMemory(scratch); }
      output.push({ ...frame, data, native: { ...native, pixels, rgba: data } });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retained);
    throw error;
  }
}
