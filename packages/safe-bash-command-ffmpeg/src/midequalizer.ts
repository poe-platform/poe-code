import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function midequalizer(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let mask = 15;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["planes"][index] : part.slice(0, separator).trim();
    if (key !== "planes") throw new Error(`midequalizer: unsupported option ${key}`);
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const value = Number(text);
    if (!text || !Number.isInteger(value) || value < 0 || value > 15) throw new Error("midequalizer: invalid planes");
    mask = value;
  }
  if (main.length !== reference.length) throw new Error("midequalizer: inputs must have matching frame counts");
  const output: MediaVideoFrame[] = [];
  const scratchBytes = 2 * 256 * Uint32Array.BYTES_PER_ELEMENT + 256;
  let retained = 0;
  try {
    budget.allocateMemory(scratchBytes);
    const first = new Uint32Array(256);
    const second = new Uint32Array(256);
    const mapping = new Uint8Array(256);
    for (const [index, frame] of main.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const other = reference[index]!;
      const { width, height } = frame;
      if (width !== other.width || height !== other.height) {
        throw new Error("midequalizer: inputs must have matching dimensions");
      }
      if (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("midequalizer: inputs must have matching timestamps and frame durations");
      }
      const planes = frame.native?.format === 5 ? 3 : 1;
      const size = width * height;
      if ([frame, other].some(input => !input.native || ![5, 8].includes(input.native.format) ||
          input.native.format !== frame.native?.format || input.native.rgba !== input.data ||
          input.native.width !== width || input.native.height !== height || input.native.pixels.length !== size * planes)) {
        throw new Error("midequalizer: requires matching native 8-bit grayscale or YUV444P inputs");
      }
      const source = frame.native!, target = other.native!;
      budget.recordFrame(width, height);
      retained += size * (planes + 4);
      budget.allocateMemory(size * (planes + 4));
      const pixels = new Uint8Array(size * planes);
      const data = new Uint8Array(size * 4);
      for (let plane = 0; plane < planes; plane++) {
        const base = plane * size;
        const selected = mask & (1 << plane);
        if (selected) {
          first.fill(0);
          second.fill(0);
          for (let offset = 0; offset < size; offset++) {
            if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            first[source.pixels[base + offset]!]!++;
            second[target.pixels[base + offset]!]!++;
          }
          for (let value = 1; value < 256; value++) {
            first[value]! += first[value - 1]!;
            second[value]! += second[value - 1]!;
          }
          // Cumulative counts select the reference sample at the last tied source rank.
          let match = 0;
          for (let value = 0; value < 256; value++) {
            while (match < 255 && second[match]! < first[value]!) match++;
            mapping[value] = Math.floor((value + match) / 2);
          }
        }
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const value = source.pixels[base + offset]!;
          const filtered = selected ? mapping[value]! : value;
          pixels[base + offset] = filtered;
          if (planes === 1) {
            data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = filtered;
            data[offset * 4 + 3] = 255;
          }
        }
      }
      if (planes === 3) {
        // Convert bounded chunks so RGBA scratch and cancellation latency stay bounded.
        const chunkSize = Math.min(size, 4096), scratch = chunkSize * 14 + 128;
        try {
          budget.allocateMemory(scratch);
          const chunkPixels = new Uint8Array(chunkSize * 3);
          for (let start = 0; start < size; start += chunkSize) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            const count = Math.min(chunkSize, size - start);
            for (let plane = 0; plane < 3; plane++) {
              chunkPixels.set(pixels.subarray(plane * size + start, plane * size + start + count), plane * count);
            }
            const rgba = data.subarray(start * 4, (start + count) * 4);
            const chunk = { ...source, width: count, height: 1, pixels: chunkPixels.subarray(0, count * 3), rgba };
            rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native: chunk }, count, 1)!);
            signal?.throwIfAborted(); budget.checkCpu();
          }
        } finally { budget.releaseMemory(scratch); }
      }
      output.push({ ...frame, data, native: { ...source, pixels, rgba: data } });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retained);
    throw error;
  } finally { budget.releaseMemory(scratchBytes); }
}
