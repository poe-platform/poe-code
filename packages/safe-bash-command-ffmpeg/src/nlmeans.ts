import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function nlmeans(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { s: 1, p: 7, pc: 0, r: 15, rc: 0 };
  const keys = Object.keys(options);
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    if (key !== "s" && key !== "p" && key !== "pc" && key !== "r" && key !== "rc") {
      throw new Error(`nlmeans: unsupported option ${key}`);
    }
    if (separator >= 0) position = keys.indexOf(key) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const min = key === "pc" || key === "rc" ? 0 : 1, max = key === "s" ? 30 : 99;
    const value = parseFilterExpression(text, "nlmeans", { min, max, default: options[key] });
    if (!text || !Number.isFinite(value) || value < min || value > max) throw new Error(`nlmeans: invalid ${key}`);
    options[key] = key === "s" ? value : Math.round(value);
  }
  options.pc ||= options.p;
  options.rc ||= options.r;
  // FFmpeg promotes even patch/search sizes to the next odd size.
  const patches = [options.p | 1, options.pc | 1, options.pc | 1];
  const searches = [options.r | 1, options.rc | 1, options.rc | 1];
  const denominator = (options.s * 10) ** 2;
  let outputBytes = 0;
  const output: MediaVideoFrame[] = [];
  signal?.throwIfAborted(); budget.checkCpu();
  try {
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const { width, height, native } = frame;
      const size = width * height;
      if (!Number.isSafeInteger(size) || width <= 0 || height <= 0 ||
        !native || native.rgba !== frame.data || native.width !== width || native.height !== height ||
        native.format !== 5 || native.pixels.length !== size * 3) {
        throw new Error("nlmeans: requires retained 8-bit YUV444P input");
      }
      // Only the output planes and their RGBA view are allocated; patch distances
      // are accumulated directly, without a frame-sized distance table.
      outputBytes += size * 7;
      budget.allocateMemory(size * 7);
      const pixels = new Uint8Array(size * 3);
      let work = 0;
      for (let plane = 0; plane < 3; plane++) {
        const patch = patches[plane]! >> 1, search = searches[plane]! >> 1;
        const offset = plane * size;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          let weighted = native.pixels[offset + y * width + x]!, weights = 1;
          for (let ny = Math.max(0, y - search); ny <= Math.min(height - 1, y + search); ny++) {
            for (let nx = Math.max(0, x - search); nx <= Math.min(width - 1, x + search); nx++) {
              if (ny === y && nx === x) continue;
              let distance = 0;
              for (let py = -patch; py <= patch; py++) {
                const row = offset + Math.max(0, Math.min(height - 1, y + py)) * width;
                const neighborRow = offset + Math.max(0, Math.min(height - 1, ny + py)) * width;
                for (let px = -patch; px <= patch; px++) {
                  if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
                  const difference = native.pixels[row + Math.max(0, Math.min(width - 1, x + px))]! -
                    native.pixels[neighborRow + Math.max(0, Math.min(width - 1, nx + px))]!;
                  distance += difference * difference;
                }
              }
              const weight = Math.exp(-distance / denominator);
              weights += weight;
              weighted += weight * native.pixels[offset + ny * width + nx]!;
            }
          }
          pixels[offset + y * width + x] = Math.round(weighted / weights);
        }
      }
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const filtered = { ...native, pixels };
      const data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
      output.push({ ...frame, data, native: { ...filtered, rgba: data } });
    }
    outputBytes = 0;
    return output;
  } finally {
    budget.releaseMemory(outputBytes);
  }
}
