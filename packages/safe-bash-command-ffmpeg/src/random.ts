import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { md5 } from "safe-bash-checksum-engine/md5";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function* randomFrames(
  frames: Iterable<MediaVideoFrame> | AsyncIterable<MediaVideoFrame>, argument: string,
  budget: MediaBudgetTracker, signal?: AbortSignal
): AsyncGenerator<MediaVideoFrame> {
  let count = 30, seed = -1;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["frames", "seed"][index] : part.slice(0, separator).trim();
    if (key !== "frames" && key !== "seed") throw new Error(`random: unsupported option ${key ?? part}`);
    const min = key === "frames" ? 2 : -1, max = key === "frames" ? 512 : 0xffffffff;
    const value = parseFilterExpression(separator < 0 ? part : part.slice(separator + 1), "random", {
      min, max, default: key === "frames" ? 30 : -1
    });
    if (!Number.isFinite(value) || value < min || value > max) throw new RangeError(`random: invalid ${key}`);
    if (key === "frames") count = Math.round(value);
    else seed = Math.round(value);
  }
  if (seed < 0) seed = Math.floor(Math.random() * 0x100000000);

  // Cache references and a ring of timestamp/duration slots; pixel buffers stay
  // source-owned. No clip or picture copies are needed to reorder frames.
  const allocated = 272 + count * 24;
  let outputBytes = 0;
  try {
    budget.allocateMemory(allocated);
    signal?.throwIfAborted();
    budget.checkCpu();
    const cache: MediaVideoFrame[] = [];
    const timestamps = new Float64Array(count);
    const durations = new Float64Array(count);
    const state = new Uint32Array(64);
    let digest: Uint8Array = new Uint8Array(16);
    // FFmpeg's additive lagged Fibonacci generator expands the seed with MD5.
    for (let i = 8; i < 64; i += 4) {
      new DataView(digest.buffer, digest.byteOffset, 16).setUint32(0, seed, true);
      digest[4] = i;
      digest = md5(digest);
      const view = new DataView(digest.buffer, digest.byteOffset, 16);
      for (let j = 0; j < 4; j++) state[i + j] = view.getUint32(j * 4, true);
    }
    let randomIndex = 0, oldest = 0, work = 0;
    for await (const frame of frames) {
      if (++work % 256 === 0) await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.recordFrame(frame.width, frame.height);
      if (cache.length < count) {
        timestamps[cache.length] = frame.ptsSeconds;
        durations[cache.length] = frame.durationSeconds;
        cache.push(frame);
        continue;
      }
      const random = (state[(randomIndex - 24) & 63]! + state[(randomIndex - 55) & 63]!) >>> 0;
      state[randomIndex++ & 63] = random;
      const slot = random % count;
      outputBytes = 128;
      budget.allocateMemory(outputBytes);
      const output = { ...cache[slot]!, ptsSeconds: timestamps[oldest]!, durationSeconds: durations[oldest]! };
      cache[slot] = frame;
      timestamps[oldest] = frame.ptsSeconds;
      durations[oldest] = frame.durationSeconds;
      oldest = (oldest + 1) % count;
      outputBytes = 0;
      yield output;
    }
    // EOF drains the remaining cache in reverse slot order, without drawing RNG.
    while (cache.length) {
      if (++work % 256 === 0) await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      outputBytes = 128;
      budget.allocateMemory(outputBytes);
      const output = { ...cache.pop()!, ptsSeconds: timestamps[oldest]!, durationSeconds: durations[oldest]! };
      oldest = (oldest + 1) % count;
      outputBytes = 0;
      yield output;
    }
  } finally {
    budget.releaseMemory(allocated + outputBytes);
  }
}
