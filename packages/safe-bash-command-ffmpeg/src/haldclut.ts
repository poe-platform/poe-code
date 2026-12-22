import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";

export async function haldclut(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let first = false, shortest = false, repeatLast = true, nearest = false, eofAction = "repeat", interpolation = "tetrahedral";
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
    else if (key === "ts_sync_mode" && ["default", "nearest", "0", "1"].includes(value)) nearest = value === "nearest" || value === "1";
    else throw new Error(`haldclut: unsupported option ${part}`);
  }
  if (!["nearest", "0", "trilinear", "1"].includes(interpolation)) throw new Error("haldclut: unsupported interpolation");
  const trilinear = interpolation === "trilinear" || interpolation === "1";
  repeatLast &&= eofAction !== "pass" && eofAction !== "2";
  shortest ||= repeatLast && (eofAction === "endall" || eofAction === "1");
  if (main.length && !reference.length) throw new Error("haldclut: requires a CLUT frame");
  const output: MediaVideoFrame[] = [];
  const lastPts = reference.at(-1)?.ptsSeconds ?? -Infinity;
  let clutIndex = -1, retainedBytes = 0;
  try {
    for (let index = 0; index < main.length || !shortest && repeatLast && clutIndex + 1 < reference.length; index++) {
      const frame = main[index] ?? main.at(-1);
      if (!frame) break;
      // Once the main input ends, remaining CLUT timestamps repeat its final picture.
      const timing = main[index] ?? reference[clutIndex + 1]!;
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (shortest && timing.ptsSeconds > lastPts + 1e-9) break;
      if (!repeatLast && timing.ptsSeconds > lastPts + 1e-9) {
        output.push(frame);
        continue;
      }
      while (reference[clutIndex + 1]) {
        const next = reference[clutIndex + 1]!, previous = reference[clutIndex];
        // Midpoint ties retain the earlier CLUT, matching FFmpeg framesync.
        if (next.ptsSeconds > timing.ptsSeconds + 1e-9 && !(nearest && previous &&
            next.ptsSeconds - timing.ptsSeconds < timing.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
        clutIndex++;
        if (clutIndex % 4096 === 4095) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      if (clutIndex < 0) throw new Error("haldclut: CLUT must start no later than the main input");
      const clut = reference[first ? 0 : clutIndex]!;
      const level = Math.round(Math.cbrt(clut.width));
      if (level < 2 || level ** 3 !== clut.width || clut.width !== clut.height ||
          clut.data.length !== clut.width * clut.height * 4) {
        throw new Error("haldclut: expected a square Hald CLUT with a cubed side length");
      }
      if (frame.data.length !== frame.width * frame.height * 4) throw new Error("haldclut: invalid RGBA frame");
      const size = level * level, scale = Math.fround(1 / 255);
      budget.recordFrame(frame.width, frame.height);
      retainedBytes += frame.data.length + 136;
      budget.allocateMemory(frame.data.length + 136);
      const data = new Uint8Array(frame.data.length);
      for (let start = 0; start < frame.width * frame.height; start += 4096) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        const end = Math.min(start + 4096, frame.width * frame.height);
        for (let pixel = start; pixel < end; pixel++) {
          budget.checkCpu(); signal?.throwIfAborted();
          const offset = pixel * 4;
          // Hald stores the RGB cube with red advancing fastest, then green, then blue.
          const red = Math.min(size - 1, Math.fround(Math.fround(frame.data[offset]! * scale) * (size - 1)));
          const green = Math.min(size - 1, Math.fround(Math.fround(frame.data[offset + 1]! * scale) * (size - 1)));
          const blue = Math.min(size - 1, Math.fround(Math.fround(frame.data[offset + 2]! * scale) * (size - 1)));
          const r = trilinear ? Math.floor(red) : Math.round(red);
          const g = trilinear ? Math.floor(green) : Math.round(green);
          const b = trilinear ? Math.floor(blue) : Math.round(blue);
          const lookup = (r + size * (g + size * b)) * 4;
          if (trilinear) {
            const dr = r < size - 1 ? 4 : 0;
            const dg = g < size - 1 ? size * 4 : 0;
            const db = b < size - 1 ? size * size * 4 : 0;
            for (let channel = 0; channel < 3; channel++) {
              const i = lookup + channel;
              // Normalize each corner and blend red, green, then blue with FFmpeg's float32 arithmetic.
              const c00 = mix(Math.fround(clut.data[i]! / 255), Math.fround(clut.data[i + dr]! / 255), red - r);
              const c10 = mix(Math.fround(clut.data[i + dg]! / 255), Math.fround(clut.data[i + dg + dr]! / 255), red - r);
              const c01 = mix(Math.fround(clut.data[i + db]! / 255), Math.fround(clut.data[i + db + dr]! / 255), red - r);
              const c11 = mix(Math.fround(clut.data[i + db + dg]! / 255), Math.fround(clut.data[i + db + dg + dr]! / 255), red - r);
              const value = mix(mix(c00, c10, green - g), mix(c01, c11, green - g), blue - b);
              data[offset + channel] = Math.max(0, Math.min(255, Math.trunc(Math.fround(value * 255))));
            }
          } else {
            data[offset] = clut.data[lookup]!;
            data[offset + 1] = clut.data[lookup + 1]!;
            data[offset + 2] = clut.data[lookup + 2]!;
          }
          data[offset + 3] = frame.data[offset + 3]!;
        }
      }
      const mapped = { ...frame, ptsSeconds: timing.ptsSeconds, data };
      delete mapped.native;
      output.push(mapped);
    }
    retainedBytes = 0;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}

function mix(a: number, b: number, fraction: number): number {
  return Math.fround(a + Math.fround(Math.fround(b - a) * fraction));
}
