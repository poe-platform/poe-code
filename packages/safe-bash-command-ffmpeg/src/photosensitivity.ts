import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type PhotoFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* photosensitivity(
  frames: Iterable<PhotoFrame> | AsyncIterable<PhotoFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal
): AsyncGenerator<PhotoFrame> {
  if (argument) throw new Error("photosensitivity: unsupported options; supported profile uses defaults");
  // FFmpeg's defaults: 8x8 RGB means, 30 weighted deltas, threshold factor 1.
  // Gray contributes the same difference to all three RGB channels.
  const threshold = 15360;
  let allocated = 0, outputBytes = 0, width = 0, height = 0, position = 0, work = 0;
  let retained: Uint8Array | undefined;
  let previous: Uint8Array | undefined;
  let grid: Uint8Array | undefined;
  let history: Int32Array | undefined;

  async function sample(pixels: Uint8Array, stride: number): Promise<number> {
    let difference = 0;
    for (let gy = 0; gy < 8; gy++) for (let gx = 0; gx < 8; gx++) {
      const x0 = Math.floor(width * gx / 8), x1 = Math.floor(width * (gx + 1) / 8);
      const y0 = Math.floor(height * gy / 8), y1 = Math.floor(height * (gy + 1) / 8);
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        sum += pixels[(y * width + x) * stride]!;
      }
      const cell = gy * 8 + gx, area = (x1 - x0) * (y1 - y0);
      grid![cell] = area ? Math.floor(sum / area) : 0;
      difference += 3 * Math.abs(grid![cell]! - previous![cell]!);
    }
    return difference;
  }

  try {
    let first = true;
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        source.format === 8 ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("photosensitivity: requires 8-bit grayscale input");
      }
      if (!retained) {
        ({ width, height } = frame);
        allocated = width * height + 248;
        budget.allocateMemory(allocated);
        retained = new Uint8Array(width * height);
        previous = new Uint8Array(64);
        grid = new Uint8Array(64);
        history = new Int32Array(30);
      } else if (width !== frame.width || height !== frame.height) {
        throw new Error("photosensitivity: frames must have matching dimensions");
      }
      // This also cooperates on streams of tiny frames.
      if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      let currentBadness = 0;
      for (let i = 1; i < 30; i++) currentBadness += i * history![(position + i) % 30]!;
      currentBadness = Math.floor(currentBadness / 30);
      const pixels = native?.pixels ?? frame.data, stride = native ? 1 : 4;
      let frameBadness = await sample(pixels, stride);
      const newBadness = currentBadness + frameBadness;
      let fixedBadness = newBadness, factor = 1;
      const replace = !first && newBadness >= threshold;
      if (replace) factor = Math.fround((threshold - currentBadness) / frameBadness);
      if (!replace || factor > 0) {
        const multiplier = replace ? Math.trunc(factor * 256) : 256;
        for (let p = 0; p < retained.length; p++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          retained[p] = (retained[p]! * (256 - multiplier) + pixels[p * stride]! * multiplier) >> 8;
        }
        if (replace) {
          frameBadness = await sample(retained, 1);
          fixedBadness = currentBadness + frameBadness;
        }
        previous!.set(grid!);
        history![position] = frameBadness;
      } else history![position] = 0;
      first = false;
      position = (position + 1) % 30;

      // Only replacement frames need new pixel storage. The single private gray
      // reference cannot be changed by downstream filters or earlier outputs.
      outputBytes = (replace ? width * height * 5 : 0) + 512 + Object.keys(frame.filterMetadata ?? {}).length * 16;
      budget.allocateMemory(outputBytes);
      let output = frame;
      if (replace) {
        const data = new Uint8Array(width * height * 4);
        const gray = new Uint8Array(width * height);
        for (let p = 0; p < gray.length; p++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const value = retained[p]!;
          gray[p] = value;
          data[p * 4] = data[p * 4 + 1] = data[p * 4 + 2] = value;
          data[p * 4 + 3] = 255;
        }
        output = { ...frame, data, native: { pixels: gray, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
      }
      outputBytes = 0;
      yield { ...output, filterMetadata: { ...frame.filterMetadata,
        "lavfi.photosensitivity.badness": Math.fround(newBadness / threshold).toFixed(6),
        "lavfi.photosensitivity.fixed-badness": Math.fround(fixedBadness / threshold).toFixed(6),
        "lavfi.photosensitivity.frame-badness": Math.fround(frameBadness / threshold).toFixed(6),
        "lavfi.photosensitivity.factor": Number.isNaN(factor) ? "-nan" : factor === -Infinity ? "-inf" : factor.toFixed(6)
      } };
    }
  } finally {
    budget.releaseMemory(allocated + outputBytes);
  }
}
