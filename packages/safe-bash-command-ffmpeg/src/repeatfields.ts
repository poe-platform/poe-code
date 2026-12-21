import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function repeatfields(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  if (argument) throw new Error("repeatfields: options are not supported");
  if (pixelFormat !== "gray") throw new Error("repeatfields: only 8-bit gray video is supported");
  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0;
  try {
    for (const [index, frame] of frames.entries()) {
      await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      const previous = frames[Math.max(0, index - 1)]!;
      if (previous.width !== frame.width || previous.height !== frame.height) {
        throw new Error("repeatfields: adjacent frames must have matching dimensions");
      }
      budget.recordFrame(frame.width, frame.height);
      const bytes = index === 0 ? 0 : frame.width * frame.height * 4;
      retainedBytes += bytes + 128;
      budget.allocateMemory(bytes + 128);
      // The first picture passes through. Read later fields from the original
      // frames, never from the already combined output or a copied input clip.
      if (index === 0) { output.push(frame); continue; }
      const data = new Uint8Array(bytes), stride = frame.width * 4;
      for (let offset = 0; offset < bytes; offset += 65536) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
        const end = Math.min(offset + 65536, bytes);
        for (let start = offset; start < end;) {
          const row = Math.floor(start / stride);
          const stop = Math.min((row + 1) * stride, end);
          const source = row % 2 === 0 ? previous : frame;
          data.set(source.data.subarray(start, stop), start);
          start = stop;
        }
      }
      const combined = { ...frame, data };
      delete combined.native;
      output.push(combined);
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
