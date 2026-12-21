import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function morpho(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { mode: 0, planes: 7, structure: 1 };
  const keys = Object.keys(options) as (keyof typeof options)[];
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : keys.find(key => key === part.slice(0, separator).trim());
    if (!key) throw new Error("morpho: unsupported option");
    if (separator >= 0) position = keys.indexOf(key) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const constants = key === "mode" ? { erode: 0, dilate: 1 } : key === "structure" ? { first: 0, all: 1 } : {};
    const value = parseFilterExpression(text, `morpho: ${key}`, constants);
    const maximum = key === "planes" ? 15 : 1;
    if (!text || !Number.isInteger(value) || value < 0 || value > maximum) throw new Error(`morpho: unsupported ${key}`);
    options[key] = value;
  }
  if (main.length && (!reference.length || (options.structure && main.length !== reference.length))) {
    throw new Error("morpho: structure=all requires matching frame counts; structure=first requires a structure frame");
  }
  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0;
  try {
    for (const [index, frame] of main.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const other = reference[options.structure ? index : 0]!;
      const timedFrame = options.structure ? frame : main[0]!;
      if (Math.abs(timedFrame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(timedFrame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("morpho: inputs must have matching timestamps and frame durations");
      }
      const source = frame.native, structure = other.native;
      if (!source || !structure || ![5, 8].includes(source.format) || source.format !== structure.format ||
          [frame, other].some(input => input.native!.rgba !== input.data ||
            input.native!.width !== input.width || input.native!.height !== input.height ||
            input.native!.pixels.length !== input.width * input.height * (source.format === 8 ? 1 : 3))) {
        throw new Error("morpho: requires matching native 8-bit gray or YUV444P inputs");
      }
      const planeCount = source.format === 8 ? 1 : 3;
      if (!(options.planes & ((1 << planeCount) - 1))) { output.push(frame); continue; }
      const { width, height } = frame, size = width * height;
      const structureSize = other.width * other.height;
      const scratchBytes = structureSize * 2 * Int32Array.BYTES_PER_ELEMENT;
      budget.recordFrame(width, height);
      try {
        budget.allocateMemory(scratchBytes);
        // Reuse one plane's offsets; no neighborhoods or intermediate frames are retained.
        const offsets = new Int32Array(structureSize * 2);
        const frameBytes = size * (planeCount + 4);
        retainedBytes += frameBytes;
        budget.allocateMemory(frameBytes);
        const pixels = new Uint8Array(source.pixels.length);
        for (let offset = 0; offset < pixels.length; offset += 4096) {
          pixels.set(source.pixels.subarray(offset, offset + 4096), offset);
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
        let work = 0;
        function* filter() {
          for (let plane = 0; plane < planeCount; plane++) {
            if (!(options.planes & (1 << plane))) continue;
            let count = 0;
            for (let y = 0; y < other.height; y++) for (let x = 0; x < other.width; x++) {
              if (structure!.pixels[plane * structureSize + y * other.width + x]! >= 128) {
                offsets[count++] = x - Math.floor((other.width - 1) / 2);
                offsets[count++] = y - Math.floor((other.height - 1) / 2);
              }
              if (++work % 4096 === 0) yield;
            }
            if (!count) continue;
            const start = plane * size;
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
              let value = options.mode === 1 ? 0 : 255;
              for (let point = 0; point < count; point += 2) {
                const nx = x + offsets[point]!, ny = y + offsets[point + 1]!;
                if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
                  const sample = source!.pixels[start + ny * width + nx]!;
                  value = options.mode === 1 ? Math.max(value, sample) : Math.min(value, sample);
                }
                if (++work % 4096 === 0) yield;
              }
              pixels[start + y * width + x] = value;
            }
          }
        }
        for (const ignored of filter()) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
        const native = { ...source, pixels };
        const data = scaleVideoPicture({ ...frame, native }, width, height)!;
        output.push({ ...frame, data, native: { ...native, rgba: data } });
      } finally { budget.releaseMemory(scratchBytes); }
    }
    retainedBytes = 0;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
