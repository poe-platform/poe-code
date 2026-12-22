import { type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function histeq(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { strength: 0.2, intensity: 0.21, antibanding: 0 };
  let position = 0;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const part of parts) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["strength", "intensity", "antibanding"][position++] : part.slice(0, separator).trim();
    if (key !== "strength" && key !== "intensity" && key !== "antibanding") throw new Error(`histeq: unsupported option ${key}`);
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const value = parseFilterExpression(text, "histeq", key === "antibanding" ? { none: 0, weak: 1, strong: 2 } : {});
    if (!text || !Number.isFinite(value) || value < 0 || value > (key === "antibanding" ? 2 : 1)) {
      throw new RangeError(`histeq: invalid ${key}`);
    }
    options[key] = key === "antibanding" ? Math.round(value) : Math.fround(value);
  }
  const strength = Math.trunc(Math.fround(options.strength * 1000));
  const intensity = Math.trunc(Math.fround(options.intensity * 1000));
  budget.allocateMemory(256 * 4 + frames.length * 8);
  const table = new Int32Array(256);
  const output: MediaVideoFrame[] = [];
  try {
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      budget.recordFrame(frame.width, frame.height);
      const pixels = frame.width * frame.height;
      budget.allocateMemory(pixels * 4);
      const data = new Uint8Array(pixels * 4);
      table.fill(0);
      // The alpha byte is the native filter's luminance scratch, retained in RGBA output.
      for (let start = 0; start < pixels; start += 4096) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        for (let pixel = start; pixel < Math.min(pixels, start + 4096); pixel++) {
          const offset = pixel * 4;
          const luma = (55 * frame.data[offset]! + 182 * frame.data[offset + 1]! + 19 * frame.data[offset + 2]!) >> 8;
          data[offset + 3] = luma;
          table[luma] = table[luma]! + 1;
        }
      }
      let cumulative = 0;
      for (let luma = 0; luma < 256; luma++) {
        cumulative += table[luma]!;
        const equalized = Math.trunc(cumulative * intensity / pixels);
        table[luma] = Math.trunc(strength * equalized / 255) + Math.trunc((255 - strength) * luma / 255);
      }
      let random = 739187;
      for (let start = 0; start < pixels; start += 4096) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        for (let pixel = start; pixel < Math.min(pixels, start + 4096); pixel++) {
          const offset = pixel * 4, luma = data[offset + 3]!;
          if (luma === 0) continue;
          let mapped = table[luma]!;
          if (options.antibanding !== 0) {
            let low = table[luma - 1]!, high = table[Math.min(255, luma + 1)]!;
            if (options.antibanding === 1) {
              low = Math.trunc((mapped + low) / 2);
              high = Math.trunc((mapped + high) / 2);
            }
            if (low !== high) {
              random = (random * 4096 + 150889) % 714025;
              mapped = low + Math.trunc((high - low + 1) * random / 714025);
            }
          }
          const max = Math.max(frame.data[offset]!, frame.data[offset + 1]!, frame.data[offset + 2]!);
          const clipped = Math.trunc(max * mapped / luma) > 255;
          for (let channel = 0; channel < 3; channel++) {
            data[offset + channel] = Math.trunc(frame.data[offset + channel]! * (clipped ? 255 : mapped) / (clipped ? max : luma));
          }
        }
      }
      const filtered = { ...frame, data };
      delete filtered.native;
      output.push(filtered);
    }
    return output;
  } finally {
    budget.releaseMemory(table.byteLength);
  }
}
