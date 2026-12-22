import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseColorRgba } from "./ffmpeg-colors.js";

export async function normalize(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
  // Reuse channel endpoints, extrema and scales; never retain previous pictures.
  const scratchBytes = 15 * Float32Array.BYTES_PER_ELEMENT;
  let outputBytes = 0;
  try {
    budget.allocateMemory(scratchBytes);
    const values = new Float32Array(15);
    values.fill(256, 3, 6);
    for (const [position, option] of (argument ? argument.split(":") : []).entries()) {
      const equals = option.indexOf("=");
      const key = equals < 0 ? ["blackpt", "whitept", "smoothing", "independence", "strength"][position] : option.slice(0, equals).trim();
      const text = (equals < 0 ? option : option.slice(equals + 1)).trim();
      if (key === "blackpt" || key === "whitept") {
        const color = parseColorRgba(text);
        for (let channel = 0; channel < 3; channel++) {
          // FFmpeg expands the 8-bit endpoint before reducing it to this depth.
          values[(key === "blackpt" ? 0 : 3) + channel] = color[channel]! + (color[channel]! & 1);
        }
      } else if (key === "smoothing" || key === "independence" || key === "strength") {
        if (!text || Number(text) !== (key === "smoothing" ? 0 : 1)) {
          throw new Error(`normalize: only default ${key} is supported`);
        }
      } else throw new Error(`normalize: unsupported option ${key ?? option}`);
    }
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const pixels = frame.width * frame.height;
      if (frame.data.length !== pixels * 4) throw new Error("normalize: invalid RGBA frame");
      budget.recordFrame(frame.width, frame.height);
      values.fill(255, 6, 9);
      values.fill(0, 9, 12);
      for (let pixel = 0; pixel < pixels; pixel++) {
        if (pixel % 4096 === 0) await yieldTurn(signal);
        signal?.throwIfAborted(); budget.checkCpu();
        for (let channel = 0; channel < 3; channel++) {
          const value = frame.data[pixel * 4 + channel]!;
          values[6 + channel] = Math.min(values[6 + channel]!, value);
          values[9 + channel] = Math.max(values[9 + channel]!, value);
        }
      }
      for (let channel = 0; channel < 3; channel++) {
        const range = values[9 + channel]! - values[6 + channel]!;
        values[12 + channel] = range === 0 ? 0 : (values[3 + channel]! - values[channel]!) / range;
      }
      outputBytes += frame.data.length;
      budget.allocateMemory(frame.data.length);
      const data = new Uint8Array(frame.data.length);
      for (let pixel = 0; pixel < pixels; pixel++) {
        if (pixel % 4096 === 0) await yieldTurn(signal);
        signal?.throwIfAborted(); budget.checkCpu();
        for (let channel = 0; channel < 3; channel++) {
          const value = Math.fround(Math.fround((frame.data[pixel * 4 + channel]! - values[6 + channel]!) * values[12 + channel]!) + values[channel]!);
          data[pixel * 4 + channel] = Math.max(0, Math.min(255, Math.trunc(value + 0.5)));
        }
        data[pixel * 4 + 3] = frame.data[pixel * 4 + 3]!;
      }
      const mapped = { ...frame, data };
      delete mapped.native;
      output.push(mapped);
    }
    outputBytes = 0;
    return output;
  } finally { budget.releaseMemory(scratchBytes + outputBytes); }
}
