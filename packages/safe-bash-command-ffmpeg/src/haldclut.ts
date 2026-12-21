import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";

export async function haldclut(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let first = false, shortest = false, repeatLast = true, eofAction = "repeat", interpolation = "tetrahedral";
  for (const [index, part] of (argument ? argument.split(":") : []).entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 && index === 0 ? "interp" : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (!value) throw new Error(`haldclut: missing value for ${key}`);
    if (key === "interp") interpolation = value;
    else if (key === "clut" && ["first", "all", "0", "1"].includes(value)) first = value === "first" || value === "0";
    else if (key === "shortest") shortest = parseFilterBoolean(value, "haldclut: invalid shortest");
    else if (key === "repeatlast") repeatLast = parseFilterBoolean(value, "haldclut: invalid repeatlast");
    else if (key === "eof_action" && ["repeat", "endall", "pass", "0", "1", "2"].includes(value)) eofAction = value;
    else throw new Error(`haldclut: unsupported option ${part}`);
  }
  if (!["nearest", "0"].includes(interpolation)) throw new Error("haldclut: only nearest interpolation is supported");
  repeatLast &&= eofAction !== "pass" && eofAction !== "2";
  shortest ||= repeatLast && (eofAction === "endall" || eofAction === "1");
  if (main.length && !reference.length) throw new Error("haldclut: requires a CLUT frame");
  const output: MediaVideoFrame[] = [];
  const lastPts = reference.at(-1)?.ptsSeconds ?? -Infinity;
  let clutIndex = 0, retainedBytes = 0;
  try {
    for (const frame of main) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (shortest && frame.ptsSeconds > lastPts + 1e-9) break;
      if (!repeatLast && frame.ptsSeconds > lastPts + 1e-9) {
        output.push(frame);
        continue;
      }
      if (!first) while (reference[clutIndex + 1] && reference[clutIndex + 1]!.ptsSeconds <= frame.ptsSeconds + 1e-9) {
        clutIndex++;
        if (clutIndex % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      const clut = reference[clutIndex]!;
      if (clut.ptsSeconds > frame.ptsSeconds + 1e-9) throw new Error("haldclut: CLUT must start no later than the main input");
      const level = Math.round(Math.cbrt(clut.width));
      if (level < 2 || level ** 3 !== clut.width || clut.width !== clut.height ||
          clut.data.length !== clut.width * clut.height * 4) {
        throw new Error("haldclut: expected a square Hald CLUT with a cubed side length");
      }
      if (frame.data.length !== frame.width * frame.height * 4) throw new Error("haldclut: invalid RGBA frame");
      const size = level * level, scale = (size - 1) / 255;
      budget.recordFrame(frame.width, frame.height);
      retainedBytes += frame.data.length;
      budget.allocateMemory(frame.data.length);
      const data = new Uint8Array(frame.data.length);
      for (let start = 0; start < frame.width * frame.height; start += 4096) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        const end = Math.min(start + 4096, frame.width * frame.height);
        for (let pixel = start; pixel < end; pixel++) {
          const offset = pixel * 4;
          // Hald stores the RGB cube with red advancing fastest, then green, then blue.
          const r = Math.round(frame.data[offset]! * scale);
          const g = Math.round(frame.data[offset + 1]! * scale);
          const b = Math.round(frame.data[offset + 2]! * scale);
          const lookup = (r + size * (g + size * b)) * 4;
          data[offset] = clut.data[lookup]!;
          data[offset + 1] = clut.data[lookup + 1]!;
          data[offset + 2] = clut.data[lookup + 2]!;
          data[offset + 3] = frame.data[offset + 3]!;
        }
      }
      const mapped = { ...frame, data };
      delete mapped.native;
      output.push(mapped);
    }
    retainedBytes = 0;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
