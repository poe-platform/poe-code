import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Identical nonconstant grayscale equirectangular inputs have linear SSIM360 scores of one. */
export async function ssim360(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  if (argument) throw new Error("ssim360: options are not supported");
  if (main.length !== reference.length) throw new Error("ssim360: inputs must have matching frame counts");
  for (const [index, frame] of main.entries()) {
    await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
    const other = reference[index]!;
    if (frame.width !== other.width || frame.height !== other.height) {
      throw new Error("ssim360: inputs must have matching dimensions");
    }
    if (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
        Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
      throw new Error("ssim360: inputs must have matching timestamps and frame durations");
    }
    if ([frame, other].some(input => !input.native || input.native.format !== 8 ||
        input.native.rgba !== input.data || input.native.width !== input.width || input.native.height !== input.height ||
        input.native.pixels.length !== input.width * input.height)) {
      throw new Error("ssim360: requires native 8-bit grayscale inputs");
    }
    const pixels = frame.native!.pixels;
    const target = other.native!.pixels;
    let nonconstant = false;
    for (let offset = 0; offset < pixels.length; offset++) {
      if (offset % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
      if (pixels[offset] !== target[offset]) throw new Error("ssim360: only identical grayscale inputs are supported");
      if (pixels[offset] !== pixels[0]) nonconstant = true;
    }
    if (!nonconstant) throw new Error("ssim360: only nonconstant grayscale inputs are supported");
  }
  return main;
}
