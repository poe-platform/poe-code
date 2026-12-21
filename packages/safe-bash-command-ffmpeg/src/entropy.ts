import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type EntropyFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* entropy(
  frames: Iterable<EntropyFrame> | AsyncIterable<EntropyFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal
): AsyncGenerator<EntropyFrame> {
  if (!["", "normal", "0", "mode=normal", "mode=0"].includes(argument)) {
    throw new Error("entropy: supported mode is normal");
  }
  budget.allocateMemory(256 * Uint32Array.BYTES_PER_ELEMENT);
  try {
    const histogram = new Uint32Array(256);
    for await (const frame of frames) {
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        source.format === 8 ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("entropy: requires 8-bit grayscale input");
      }
      histogram.fill(0);
      const pixels = native?.pixels ?? frame.data;
      const stride = native ? 1 : 4;
      const size = frame.width * frame.height;
      for (let pixel = 0; pixel < size; pixel++) {
        if (pixel % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        histogram[pixels[pixel * stride]!]!++;
      }
      let value = 0;
      for (const count of histogram) {
        if (count) {
          const probability = count / size;
          value -= probability * Math.log2(probability);
        }
      }
      budget.allocateMemory(384 + Object.keys(frame.filterMetadata ?? {}).length * 16);
      yield { ...frame, filterMetadata: { ...frame.filterMetadata,
        "lavfi.entropy.entropy.normal.Y": value.toFixed(6),
        "lavfi.entropy.normalized_entropy.normal.Y": (value / 8).toFixed(6)
      } };
    }
  } finally {
    budget.releaseMemory(256 * Uint32Array.BYTES_PER_ELEMENT);
  }
}
