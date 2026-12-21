import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function mergePlanes(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const mapping = [0, 0, 0];
  let format = "yuva444p";
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = part.slice(0, separator).trim();
    const text = part.slice(separator + 1).trim();
    if (separator < 0) throw new Error("mergeplanes: requires named format and plane mappings");
    if (key === "format") { format = text; continue; }
    const option = ["map0s", "map0p", "map1s", "map1p", "map2s", "map2p"].indexOf(key);
    if (option < 0) throw new Error(`mergeplanes: unsupported option ${key}`);
    const value = parseFilterExpression(text, "mergeplanes", {});
    if (!text || !Number.isInteger(value) || value < 0 || value > (option % 2 ? 2 : 0)) {
      throw new Error(`mergeplanes: ${key} must select input 0 or an existing YUV plane`);
    }
    if (option % 2) mapping[Math.floor(option / 2)] = value;
  }
  if (format !== "yuv444p") throw new Error("mergeplanes: requires format=yuv444p");

  let outputBytes = 0;
  try {
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      const size = frame.width * frame.height;
      if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
          source.format !== 5 || source.pixels.length !== size * 3) {
        throw new Error("mergeplanes: requires retained 8-bit YUV444P input");
      }
      const bytes = size * 7;
      outputBytes += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(size * 3);
      for (let plane = 0; plane < 3; plane++) {
        const start = mapping[plane]! * size;
        for (let offset = 0; offset < size; offset += 4096) {
          await yieldTurn(signal);
          signal?.throwIfAborted();
          budget.checkCpu();
          const end = Math.min(offset + 4096, size);
          pixels.set(source.pixels.subarray(start + offset, start + end), plane * size + offset);
        }
      }
      const native = { ...source, pixels };
      const data = scaleVideoPicture({ ...frame, native }, frame.width, frame.height)!;
      budget.checkCpu();
      output.push({ ...frame, data, native: { ...native, rgba: data } });
    }
    outputBytes = 0; // Returned frames retain their reservation.
    return output;
  } finally {
    budget.releaseMemory(outputBytes);
  }
}
