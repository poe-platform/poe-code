import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function mix(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let duration = "longest";
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["inputs", "weights", "scale", "planes", "duration"][index] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "inputs") {
      if (!text || Number(text) !== 2) throw new Error("mix: requires two inputs");
    } else if (key === "duration") {
      duration = ["longest", "shortest", "first"].includes(text) ? text
        : text === "0" ? "longest" : text === "1" ? "shortest" : text === "2" ? "first" : "";
      if (!duration) throw new Error("mix: invalid duration");
    } else throw new Error(`mix: unsupported option ${key}`);
  }
  if (!main.length || !reference.length) return [];
  const timeline = duration === "first" ? main
    : duration === "shortest" ? (main.length <= reference.length ? main : reference)
      : main.length >= reference.length ? main : reference;
  const output: MediaVideoFrame[] = [];
  let retained = 0;
  try {
    for (const [index, timing] of timeline.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const frame = main[Math.min(index, main.length - 1)]!;
      const other = reference[Math.min(index, reference.length - 1)]!;
      const { width, height } = frame;
      if (width !== other.width || height !== other.height) {
        throw new Error("mix: inputs must have matching dimensions");
      }
      if ([frame, other].some(input => !Number.isFinite(input.ptsSeconds) ||
          !Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0) ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9 ||
          Math.abs(frame.ptsSeconds + Math.max(0, index - main.length + 1) * frame.durationSeconds - timing.ptsSeconds) > 1e-9 ||
          Math.abs(other.ptsSeconds + Math.max(0, index - reference.length + 1) * other.durationSeconds - timing.ptsSeconds) > 1e-9) {
        throw new Error("mix: requires matching timestamps and frame durations");
      }
      const planes = frame.native?.format === 5 ? 3 : 1;
      const size = width * height;
      if ([frame, other].some(input => !input.native || ![5, 8].includes(input.native.format) ||
          input.native.format !== frame.native?.format || input.native.rgba !== input.data ||
          input.native.width !== width || input.native.height !== height || input.native.pixels.length !== size * planes)) {
        throw new Error("mix: requires matching native 8-bit grayscale or YUV444P inputs");
      }
      const source = frame.native!, target = other.native!;
      budget.recordFrame(width, height);
      retained += size * (planes + 4);
      budget.allocateMemory(size * (planes + 4));
      const pixels = new Uint8Array(size * planes);
      const data = new Uint8Array(size * 4);
      for (let plane = 0; plane < planes; plane++) {
        const base = plane * size;
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const filtered = Math.round((source.pixels[base + offset]! + target.pixels[base + offset]!) / 2);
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
      output.push({ ...frame, ptsSeconds: timing.ptsSeconds, durationSeconds: timing.durationSeconds, data, native: { ...source, pixels, rgba: data } });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retained);
    throw error;
  }
}
