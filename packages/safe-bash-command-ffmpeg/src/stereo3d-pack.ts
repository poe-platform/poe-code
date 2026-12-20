import type { MediaVideoFrame, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function packStereoPair(
  first: MediaVideoFrame, second: MediaVideoFrame, vertical: boolean,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame> {
  if (first.width !== second.width || first.height !== second.height) {
    throw new Error("stereo3d: alternating eyes must have matching dimensions");
  }
  const width = first.width * (vertical ? 1 : 2);
  const height = first.height * (vertical ? 2 : 1);
  const source = first.native;
  const native = source?.format === 5 && [first, second].every(frame =>
    frame.native?.format === 5 && frame.native.rgba === frame.data &&
    frame.native.width === frame.width && frame.native.height === frame.height);
  budget.recordFrame(width, height);
  budget.allocateMemory(width * height * (native ? 7 : 4) + 128);
  const data = new Uint8Array(width * height * 4);
  const pixels = native ? new Uint8Array(width * height * 3) : undefined;
  for (const [eye, frame] of [first, second].entries()) {
    for (let row = 0; row < frame.height; row++) {
      for (let column = 0; column < frame.width; column += 16384) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
        const count = Math.min(16384, frame.width - column);
        const start = row * frame.width + column;
        const destination = (row + (vertical ? eye * frame.height : 0)) * width +
          (vertical ? 0 : eye * frame.width) + column;
        data.set(frame.data.subarray(start * 4, (start + count) * 4), destination * 4);
        if (pixels) {
          for (let plane = 0; plane < 3; plane++) {
            const offset = plane * frame.width * frame.height + start;
            pixels.set(frame.native!.pixels.subarray(offset, offset + count), plane * width * height + destination);
          }
        }
      }
    }
  }
  if (source && pixels) {
    return { ...first, width, height, data, native: { ...source, width, height, pixels, rgba: data } };
  }
  const { native: ignoredNative, ...frame } = first;
  return { ...frame, width, height, data };
}
