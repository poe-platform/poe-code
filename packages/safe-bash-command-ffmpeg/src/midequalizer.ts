import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function midequalizer(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  if (argument) throw new Error("midequalizer: options are not supported");
  if (main.length !== reference.length) throw new Error("midequalizer: inputs must have matching frame counts");
  const output: MediaVideoFrame[] = [];
  const scratchBytes = 2 * 256 * Uint32Array.BYTES_PER_ELEMENT + 256;
  budget.allocateMemory(scratchBytes);
  try {
    const first = new Uint32Array(256);
    const second = new Uint32Array(256);
    const mapping = new Uint8Array(256);
    for (const [index, frame] of main.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const other = reference[index]!;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("midequalizer: inputs must have matching dimensions");
      }
      if (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("midequalizer: inputs must have matching timestamps and frame durations");
      }
      if ([frame, other].some(input => !input.native || input.native.format !== 8 ||
          input.native.rgba !== input.data || input.native.width !== input.width || input.native.height !== input.height ||
          input.native.pixels.length !== input.width * input.height)) {
        throw new Error("midequalizer: requires native 8-bit grayscale inputs");
      }
      const source = frame.native!;
      const target = other.native!;
      first.fill(0);
      second.fill(0);
      for (let offset = 0; offset < source.pixels.length; offset++) {
        if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        first[source.pixels[offset]!]!++;
        second[target.pixels[offset]!]!++;
      }
      for (let value = 1; value < 256; value++) {
        first[value]! += first[value - 1]!;
        second[value]! += second[value - 1]!;
      }
      // Equal-sized frames let us compare cumulative counts without normalization.
      let match = 0;
      for (let value = 0; value < 256; value++) {
        while (match < 255 && second[match]! < first[value]!) match++;
        mapping[value] = Math.floor((value + match) / 2);
      }
      budget.recordFrame(frame.width, frame.height);
      budget.allocateMemory(source.pixels.length * 5);
      const pixels = new Uint8Array(source.pixels.length);
      const data = new Uint8Array(source.pixels.length * 4);
      for (let offset = 0; offset < pixels.length; offset++) {
        if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const value = mapping[source.pixels[offset]!]!;
        pixels[offset] = value;
        data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = value;
        data[offset * 4 + 3] = 255;
      }
      output.push({ ...frame, data, native: { ...source, pixels, rgba: data } });
    }
  } finally { budget.releaseMemory(scratchBytes); }
  return output;
}
