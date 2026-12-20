import type { MediaVideoFrame, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function extractStereoColumns(
  frame: MediaVideoFrame, firstColumn: number, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame> {
  if (frame.width % 2 !== 0) throw new Error("stereo3d: interleaved input width must be even");
  const width = frame.width / 2;
  const size = width * frame.height;
  const source = frame.native?.format === 5 && frame.native.rgba === frame.data &&
    frame.native.width === frame.width && frame.native.height === frame.height ? frame.native : undefined;
  budget.recordFrame(width, frame.height);
  budget.allocateMemory(size * (source ? 7 : 4));
  const data = new Uint8Array(size * 4);
  const pixels = source ? new Uint8Array(size * 3) : undefined;
  for (let offset = 0; offset < size; offset++) {
    if (offset % 16384 === 0) {
      await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
    }
    // Even input width makes every pair stay within its original row.
    const input = offset * 2 + firstColumn;
    for (let channel = 0; channel < 4; channel++) data[offset * 4 + channel] = frame.data[input * 4 + channel]!;
    if (source && pixels) {
      for (let plane = 0; plane < 3; plane++) pixels[plane * size + offset] = source.pixels[plane * size * 2 + input]!;
    }
  }
  if (source && pixels) {
    return { ...frame, width, data, native: { ...source, width, pixels, rgba: data } };
  }
  const { native: ignoredNative, ...output } = frame;
  return { ...output, width, data };
}
