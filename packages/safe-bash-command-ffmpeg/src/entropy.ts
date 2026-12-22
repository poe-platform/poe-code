import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type EntropyFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* entropy(
  frames: Iterable<EntropyFrame> | AsyncIterable<EntropyFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal
): AsyncGenerator<EntropyFrame> {
  const diff = ["diff", "1", "mode=diff", "mode=1"].includes(argument);
  if (!diff && !["", "normal", "0", "mode=normal", "mode=0"].includes(argument)) {
    throw new Error("entropy: supported modes are normal and diff");
  }
  const mode = diff ? "diff" : "normal";
  budget.allocateMemory(256 * Uint32Array.BYTES_PER_ELEMENT);
  let metadataBytes = 0;
  try {
    const histogram = new Uint32Array(256);
    for await (const frame of frames) {
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        [5, 8, 71].includes(source.format) ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8" && pixelFormat !== "gbrp") {
        throw new Error("entropy: requires 8-bit gray, YUV444P or GBRP input");
      }
      const rgb = native ? native.format === 71 : pixelFormat === "gbrp";
      // FFmpeg names physical GBR planes B/R/G, not their stored G/B/R channels.
      const names = rgb ? "BRG" : native?.format === 5 ? "YUV" : "Y";
      const pixels = native?.pixels ?? frame.data;
      const stride = native ? 1 : 4;
      const size = frame.width * frame.height;
      metadataBytes = 384 * names.length + Object.keys(frame.filterMetadata ?? {}).length * 16;
      budget.allocateMemory(metadataBytes);
      const metadata = { ...frame.filterMetadata };
      for (let plane = 0; plane < names.length; plane++) {
        histogram.fill(0);
        const offset = native ? plane * size : rgb ? (plane + 1) % 3 : 0;
        for (let pixel = 0; pixel < size; pixel++) {
          if (pixel % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          histogram[pixels[offset + pixel * stride]!]!++;
        }
        let value = 0;
        for (let bin = diff ? 1 : 0; bin < histogram.length; bin++) {
          const count = diff ? Math.abs(histogram[bin]! - histogram[bin - 1]!) : histogram[bin]!;
          if (count) {
            // FFmpeg stores both probability and the accumulated entropy as floats.
            const probability = Math.fround(count / Math.fround(size));
            value = Math.fround(value - probability * Math.log2(probability));
          }
        }
        metadata[`lavfi.entropy.entropy.${mode}.${names[plane]}`] = value.toFixed(6);
        metadata[`lavfi.entropy.normalized_entropy.${mode}.${names[plane]}`] = (value / 8).toFixed(6);
      }
      metadataBytes = 0; // The emitted frame retains its metadata reservation.
      yield { ...frame, filterMetadata: metadata };
    }
  } finally {
    budget.releaseMemory(256 * Uint32Array.BYTES_PER_ELEMENT + metadataBytes);
  }
}
