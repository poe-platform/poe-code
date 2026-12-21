import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function cas(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { strength: 0, planes: 7 };
  let enable: string | undefined;
  let position = 0;
  if (argument.endsWith(":")) argument = argument.slice(0, -1);
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["strength", "planes"][position++] : part.slice(0, separator).trim();
    if (separator >= 0) position = position === 0 ? 1 : 0;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "enable") { enable = text; continue; }
    if (key !== "strength" && key !== "planes") throw new Error(`cas: unsupported option ${key}`);
    const max = key === "strength" ? 1 : 15;
    const value = parseFilterExpression(text, "cas", {
      min: 0, max, default: key === "strength" ? 0 : 7,
      PI: Math.PI, E: Math.E, PHI: (1 + Math.sqrt(5)) / 2
    });
    if (!text || !Number.isFinite(value) || value < 0 || value > max || (key === "planes" && !Number.isInteger(value))) {
      throw new RangeError(`cas: invalid ${key}`);
    }
    options[key] = Math.fround(value);
  }
  const strength = -Math.fround(16 + Math.fround(Math.fround(Math.fround(4.01) - 16) * options.strength));
  const registers = new Float64Array(10);
  const output: MediaVideoFrame[] = [];
  let work = 0;
  for (const [n, frame] of frames.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const native = frame.native?.rgba === frame.data && frame.native.width === frame.width &&
      frame.native.height === frame.height ? frame.native : undefined;
    if (native ? native.format !== 8 : pixelFormat !== "gray" && pixelFormat !== "gray8") {
      throw new Error("cas: only 8-bit grayscale input is supported");
    }
    if (enable !== undefined) {
      const variables = { n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN,
        NAN: NaN, INF: Infinity, PI: Math.PI, E: Math.E, PHI: (1 + Math.sqrt(5)) / 2 };
      // Generic timeline expressions are evaluated twice per frame by FFmpeg.
      parseFilterExpression(enable, "cas enable", variables, undefined, registers);
      if (!(Math.abs(parseFilterExpression(enable, "cas enable", variables, undefined, registers)) >= 0.5)) {
        output.push(frame);
        continue;
      }
    }
    if (!(options.planes & 1)) { output.push(frame); continue; }
    const { width, height } = frame;
    budget.allocateMemory(width * height * 5);
    const pixels = new Uint8Array(width * height);
    const data = new Uint8Array(width * height * 4);
    const source = native?.pixels ?? frame.data;
    const stride = native ? 1 : 4;
    for (let y = 0; y < height; y++) {
      const above = Math.max(0, y - 1) * width;
      const row = y * width;
      const below = Math.min(height - 1, y + 1) * width;
      for (let x = 0; x < width; x++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const left = Math.max(0, x - 1);
        const right = Math.min(width - 1, x + 1);
        const top = source[(above + x) * stride]!;
        const west = source[(row + left) * stride]!;
        const center = source[(row + x) * stride]!;
        const east = source[(row + right) * stride]!;
        const bottom = source[(below + x) * stride]!;
        const low = Math.min(top, west, center, east, bottom);
        const high = Math.max(top, west, center, east, bottom);
        const minimum = low + Math.min(low, source[(above + left) * stride]!, source[(above + right) * stride]!,
          source[(below + left) * stride]!, source[(below + right) * stride]!);
        const maximum = high + Math.max(high, source[(above + left) * stride]!, source[(above + right) * stride]!,
          source[(below + left) * stride]!, source[(below + right) * stride]!);
        // Keep each arithmetic step at float32 precision before truncating to a byte.
        const amplitude = maximum === 0 ? 0 : Math.fround(Math.sqrt(Math.max(0, Math.min(1,
          Math.fround(Math.min(minimum, 511 - maximum) / maximum)))));
        const weight = Math.fround(amplitude / strength);
        const numerator = Math.fround(Math.fround((top + west + east + bottom) * weight) + center);
        const denominator = Math.fround(1 + Math.fround(4 * weight));
        const value = Math.max(0, Math.min(255, Math.trunc(Math.fround(numerator / denominator))));
        const i = row + x;
        pixels[i] = value;
        data.fill(value, i * 4, i * 4 + 3);
        data[i * 4 + 3] = frame.data[i * 4 + 3]!;
      }
    }
    output.push({ ...frame, data, native: { ...native, pixels, rgba: data, width, height,
      format: 8, fullRange: 1, colorspace: native?.colorspace ?? 5 } });
  }
  return output;
}
