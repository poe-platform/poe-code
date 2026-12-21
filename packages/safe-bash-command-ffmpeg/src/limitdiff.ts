import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function limitdiff(
  filtered: MediaVideoFrame[], source: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal,
  reference?: MediaVideoFrame[]
): Promise<MediaVideoFrame[]> {
  const options = { threshold: Math.fround(1 / 255), elasticity: 2, reference: 0, planes: 15 };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["threshold", "elasticity", "reference", "planes"][index] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key !== "threshold" && key !== "elasticity" && key !== "reference" && key !== "planes") {
      throw new Error(`limitdiff: unsupported option ${key}`);
    }
    const value = Number(text);
    const maximum = key === "threshold" || key === "reference" ? 1 : key === "elasticity" ? 10 : 15;
    if (!text || !Number.isFinite(value) || value < 0 || value > maximum ||
        (key === "reference" || key === "planes") && !Number.isInteger(value)) {
      throw new Error(`limitdiff: invalid ${key}`);
    }
    options[key] = key === "threshold" || key === "elasticity" ? Math.fround(value) : value;
  }
  if (Boolean(options.reference) !== (reference !== undefined)) {
    throw new Error(`limitdiff: reference=${options.reference} requires ${options.reference ? "three" : "two"} inputs`);
  }
  if (filtered.length !== source.length || reference !== undefined && filtered.length !== reference.length) {
    throw new Error("limitdiff: inputs must have matching frame counts");
  }
  // Native thresholds are integers calculated from single-precision options.
  const lower = Math.trunc(Math.fround(options.threshold * 255));
  const upper = Math.trunc(Math.fround(lower * options.elasticity));
  const output: MediaVideoFrame[] = [];
  for (const [index, frame] of filtered.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const other = source[index]!;
    const comparison = reference?.[index] ?? other;
    const inputs = [frame, other, comparison];
    const { width, height } = frame;
    if (inputs.some(input => width !== input.width || height !== input.height)) throw new Error("limitdiff: inputs must have matching dimensions");
    if (inputs.some(input => Math.abs(frame.ptsSeconds - input.ptsSeconds) > 1e-9 ||
        Math.abs(frame.durationSeconds - input.durationSeconds) > 1e-9)) {
      throw new Error("limitdiff: inputs must have matching timestamps and frame durations");
    }
    const planes = frame.native?.format === 5 ? 3 : 1;
    const size = width * height;
    if (inputs.some(input => !input.native || ![5, 8].includes(input.native.format) ||
        input.native.format !== frame.native?.format || input.native.rgba !== input.data ||
        input.native.width !== width || input.native.height !== height || input.native.pixels.length !== size * planes)) {
      throw new Error("limitdiff: requires matching native 8-bit gray or YUV444P inputs");
    }
    const native = frame.native!, original = other.native!.pixels;
    const referencePixels = comparison.native!.pixels;
    budget.recordFrame(width, height);
    budget.allocateMemory(size * (planes + 4));
    const pixels = new Uint8Array(size * planes);
    const data = new Uint8Array(size * 4);
    for (let plane = 0; plane < planes; plane++) {
      const base = plane * size;
      const selected = options.planes & (1 << plane);
      for (let offset = 0; offset < size; offset++) {
        if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const a = native.pixels[base + offset]!, b = original[base + offset]!;
        // The reference controls the gate, never the blended pixel values.
        const delta = a - b, distance = Math.abs(a - referencePixels[base + offset]!);
        const value = !selected || distance <= lower ? a : distance >= upper ? b :
          b + Math.trunc(delta * (upper - distance) / (upper - lower));
        pixels[base + offset] = value;
        if (planes === 1) {
          data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = value;
          data[offset * 4 + 3] = 255;
        }
      }
    }
    if (planes === 3) {
      // Keep planar bytes exact and bound RGBA conversion work and scratch.
      const chunkSize = Math.min(size, 4096), scratch = chunkSize * 14 + 128;
      budget.allocateMemory(scratch);
      try {
        const chunkPixels = new Uint8Array(chunkSize * 3);
        for (let start = 0; start < size; start += chunkSize) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          const count = Math.min(chunkSize, size - start);
          for (let plane = 0; plane < 3; plane++) {
            chunkPixels.set(pixels.subarray(plane * size + start, plane * size + start + count), plane * count);
          }
          const rgba = data.subarray(start * 4, (start + count) * 4);
          const chunk = { ...native, width: count, height: 1, pixels: chunkPixels.subarray(0, count * 3), rgba };
          rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native: chunk }, count, 1)!);
          signal?.throwIfAborted(); budget.checkCpu();
        }
      } finally { budget.releaseMemory(scratch); }
    }
    output.push({ ...frame, data, native: { ...native, pixels, rgba: data } });
  }
  return output;
}
