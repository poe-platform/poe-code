import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { morphologyPlane } from "./morphology.js";

export async function inflate(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const thresholds = [65535, 65535, 65535, 65535];
  const keys = ["threshold0", "threshold1", "threshold2", "threshold3"];
  let enable: string | undefined;
  let position = 0;
  if (argument.endsWith(":")) argument = argument.slice(0, -1);
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    if (separator >= 0) position = position === 0 ? 1 : 0;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "enable") { enable = text; continue; }
    const plane = keys.indexOf(key!);
    if (plane < 0) throw new Error(`inflate: unsupported option ${key}`);
    const value = parseFilterExpression(text, "inflate", {
      min: 0, max: 65535, default: 65535, PI: Math.PI, E: Math.E, PHI: (1 + Math.sqrt(5)) / 2
    });
    if (!text || !Number.isFinite(value) || value < 0 || value > 65535) throw new RangeError(`inflate: invalid ${key}`);
    thresholds[plane] = value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
  }

  const output: MediaVideoFrame[] = [];
  const registers = new Float64Array(10);
  for (const [n, frame] of frames.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    if (enable !== undefined) {
      const variables = { n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN };
      // Generic FFmpeg timelines evaluate the expression twice per frame.
      parseFilterExpression(enable, "inflate enable", variables, undefined, registers);
      if (!(Math.abs(parseFilterExpression(enable, "inflate enable", variables, undefined, registers)) >= 0.5)) {
        output.push(frame);
        continue;
      }
    }
    const source = frame.native;
    const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
      [0, 4, 5, 8, 12, 13, 14, 33, 79].includes(source.format) ? source : undefined;
    const gray = native ? native.format === 8 : pixelFormat === "gray" || pixelFormat === "gray8";
    if (!native && !gray) throw new Error("inflate: requires 8-bit grayscale or retained planar YUV input");
    const planeCount = gray ? 1 : native?.format === 33 || native?.format === 79 ? 4 : 3;
    if (thresholds.slice(0, planeCount).every(value => value === 0)) { output.push(frame); continue; }
    const hsub = native && [0, 4, 12, 13, 33].includes(native.format) ? 2 : 1;
    const vsub = native && [0, 12, 33].includes(native.format) ? 2 : 1;
    const input = native?.pixels ?? frame.data;
    budget.allocateMemory(input.length + (native ? frame.data.length : 0));
    const pixels = new Uint8Array(input.length);
    for (let offset = 0; offset < input.length; offset += 65536) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      pixels.set(input.subarray(offset, offset + 65536), offset);
    }
    let offset = 0;
    for (let plane = 0; plane < planeCount; plane++) {
      const chroma = plane === 1 || plane === 2;
      const width = Math.ceil(frame.width / (chroma ? hsub : 1));
      const height = Math.ceil(frame.height / (chroma ? vsub : 1));
      const start = offset;
      offset += width * height;
      const threshold = thresholds[plane]!;
      if (!threshold) continue;
      await morphologyPlane(input, pixels, { width, height, offset: start,
        format: native ? 0 : 1, operation: "inflate", threshold }, budget, signal);
    }
    if (native) {
      const filtered = { ...native, pixels };
      const data = scaleVideoPicture({ ...frame, native: filtered }, frame.width, frame.height)!;
      output.push({ ...frame, data, native: { ...filtered, rgba: data } });
    } else {
      const filtered = { ...frame, data: pixels };
      delete filtered.native;
      output.push(filtered);
    }
  }
  return output;
}
