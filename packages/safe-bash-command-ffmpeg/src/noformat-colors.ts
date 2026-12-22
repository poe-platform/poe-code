import type { MediaBudgetTracker, MediaCodecDescription, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { colorOptions } from "./color-options.js";

export async function* excludeColors<T extends MediaVideoFrame & { colorSpace?: string; colorRange?: string }>(
  frames: Iterable<T> | AsyncIterable<T>, spaces: number[], ranges: number[],
  format: string, codec: MediaCodecDescription | undefined, budget: MediaBudgetTracker, signal?: AbortSignal
) {
  for await (const frame of frames) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    const space = frame.colorSpace ?? codec?.colorSpace ?? "unknown";
    const range = frame.colorRange ?? codec?.colorRange ??
      (["gray", "rgb", "bgr", "gbr", "yuvj", "ya"].some(prefix => format.startsWith(prefix)) ? "pc" : "unknown");
    if (spaces.includes(colorOptions["-colorspace"]!.values[space] ?? 2) ||
        ranges.includes(colorOptions["-color_range"]!.values[range] ?? 0)) {
      throw new Error("noformat: excluded input color space or range requires conversion");
    }
    // Negotiation shares the already-budgeted frame and native planes; no pixel scratch is needed.
    yield frame;
  }
}
