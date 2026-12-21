import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export function parseMergePlanesMapping(argument: string) {
  const mapping = Array.from({ length: 4 }, () => ({ stream: 0, plane: 0 }));
  let format = "yuva444p";
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = part.slice(0, separator).trim();
    const text = part.slice(separator + 1).trim();
    if (separator < 0) throw new Error("mergeplanes: requires named format and plane mappings");
    if (key === "format") { format = text; continue; }
    const option = ["map0s", "map0p", "map1s", "map1p", "map2s", "map2p", "map3s", "map3p"].indexOf(key);
    if (option < 0) throw new Error(`mergeplanes: unsupported option ${key}`);
    const value = parseFilterExpression(text, "mergeplanes", {});
    if (!text || !Number.isInteger(value) || value < 0 || value > (option % 2 ? 2 : 3)) {
      throw new Error(`mergeplanes: ${key} must select input 0..3 or an existing YUV plane`);
    }
    mapping[Math.floor(option / 2)]![option % 2 ? "plane" : "stream"] = value;
  }
  if (format !== "yuv444p" && format !== "yuva444p") {
    throw new Error("mergeplanes: requires format=yuv444p or yuva444p");
  }
  return mapping.slice(0, format === "yuva444p" ? 4 : 3);
}

export async function mergePlanes(
  inputs: MediaVideoFrame[][], mapping: ReturnType<typeof parseMergePlanesMapping>,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const inputCount = 1 + Math.max(...mapping.map(({ stream }) => stream));
  if (inputs.length !== inputCount) throw new Error(`mergeplanes: expected ${inputCount} video inputs`);
  const main = inputs[0]!;
  if (inputs.some(frames => frames.length !== main.length)) throw new Error("mergeplanes: inputs must have matching frame counts");
  let outputBytes = 0;
  try {
    const output: MediaVideoFrame[] = [];
    for (const [index, frame] of main.entries()) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const size = frame.width * frame.height;
      for (const frames of inputs) {
        const input = frames[index]!;
        if (input.width !== frame.width || input.height !== frame.height ||
            Math.abs(input.ptsSeconds - frame.ptsSeconds) > 1e-9 ||
            Math.abs(input.durationSeconds - frame.durationSeconds) > 1e-9) {
          throw new Error("mergeplanes: inputs must have matching dimensions, timestamps and frame durations");
        }
        const source = input.native;
        if (!source || source.rgba !== input.data || source.width !== input.width || source.height !== input.height ||
            source.format !== 5 || source.pixels.length !== size * 3) {
          throw new Error("mergeplanes: requires retained 8-bit YUV444P input");
        }
      }
      const bytes = size * (mapping.length + 4);
      outputBytes += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(size * mapping.length);
      for (const [plane, selection] of mapping.entries()) {
        const source = inputs[selection.stream]![index]!.native!;
        const start = selection.plane * size;
        for (let offset = 0; offset < size; offset += 4096) {
          await yieldTurn(signal);
          signal?.throwIfAborted();
          budget.checkCpu();
          const end = Math.min(offset + 4096, size);
          pixels.set(source.pixels.subarray(start + offset, start + end), plane * size + offset);
        }
      }
      const native = { ...frame.native!, pixels, format: mapping.length === 4 ? 79 : 5 };
      // The converter copies the source planes and RGBA output into linear memory.
      const scratch = bytes + 128;
      let data: Uint8Array;
      try {
        budget.allocateMemory(scratch);
        signal?.throwIfAborted(); budget.checkCpu();
        data = scaleVideoPicture({ ...frame, native }, frame.width, frame.height)!;
        signal?.throwIfAborted(); budget.checkCpu();
      } finally { budget.releaseMemory(scratch); }
      output.push({ ...frame, data, native: { ...native, rgba: data } });
    }
    outputBytes = 0; // Returned frames retain their reservation.
    return output;
  } finally {
    budget.releaseMemory(outputBytes);
  }
}
