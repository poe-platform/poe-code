import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function convolution(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const kernelBytes = 4 * 9 * Int32Array.BYTES_PER_ELEMENT;
  let outputBytes = 0;
  try {
    budget.allocateMemory(kernelBytes);
    const planes = Array.from({ length: 4 }, () => {
      const matrix = new Int32Array(9);
      matrix[4] = 1;
      return { matrix, rdiv: 0, bias: 0 };
    });
    const positional = ["m", "rdiv", "bias", "mode"].flatMap(suffix => planes.map((_, plane) => `${plane}${suffix}`));
    let position = 0;
    for (const part of argument ? argument.split(":") : []) {
      const separator = part.indexOf("=");
      const name = separator < 0 ? positional[position++] : part.slice(0, separator).trim();
      const plane = planes[Number(name?.[0])];
      const key = name?.slice(1);
      const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
      if (!plane || !["m", "rdiv", "bias", "mode"].includes(key ?? "")) throw new Error(`convolution: unsupported option ${name}`);
      if (key === "m") {
        const weights = text.split(/\s+/, 10).map(Number);
        if (weights.length !== 9 || weights.some(value => !Number.isInteger(value) || value < -2147483648 || value > 2147483647)) {
          throw new Error("convolution: requires a 3x3 integer matrix");
        }
        plane.matrix.set(weights);
      } else if (key === "mode") {
        if (text !== "square" && text !== "0") throw new Error("convolution: only square mode is supported");
      } else if (key === "rdiv" || key === "bias") {
        const value = parseFilterExpression(text, "convolution", { min: key === "rdiv" ? 0 : -2147483648, max: 2147483647, default: 0 });
        if (!text || !Number.isFinite(value) || value < (key === "rdiv" ? 0 : -2147483648) || value > 2147483647) {
          throw new Error(`convolution: invalid ${name}`);
        }
        plane[key] = Math.fround(value);
      }
    }
    for (const plane of planes) {
      if (!plane.rdiv) plane.rdiv = Math.fround(1 / (plane.matrix.reduce((sum, value) => (sum + value) | 0, 0) || 1));
    }
    const output: MediaVideoFrame[] = [];
    let work = 0;
    for (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      const { width, height } = frame;
      if (!source || source.rgba !== frame.data || source.width !== width || source.height !== height ||
        source.format !== 79 || source.pixels.length !== width * height * 4) {
        throw new Error("convolution: requires retained 8-bit YUVA444P input");
      }
      const bytes = source.pixels.length + frame.data.length;
      outputBytes += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(source.pixels.length);
      for (let offset = 0; offset < pixels.length; offset += 65536) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        pixels.set(source.pixels.subarray(offset, offset + 65536), offset);
      }
      for (const [plane, { matrix, rdiv, bias }] of planes.entries()) {
        if (rdiv === 1 && bias === 0 && matrix.every((value, index) => value === (index === 4 ? 1 : 0))) continue;
        const offset = plane * width * height;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            let sum = 0;
            for (let k = 0; k < 9; k++) {
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              // Native 3x3 borders mirror at the near edge and repeat the far edge.
              const row = Math.min(height - 1, Math.abs(y + Math.floor(k / 3) - 1));
              const column = Math.min(width - 1, Math.abs(x + k % 3 - 1));
              sum = (sum + source.pixels[offset + row * width + column]! * matrix[k]!) | 0;
            }
            const value = Math.trunc(Math.fround(Math.fround(Math.fround(sum * rdiv) + bias) + 0.5));
            pixels[offset + y * width + x] = Math.max(0, Math.min(255, value));
          }
        }
      }
      const native = { ...source, pixels };
      const data = scaleVideoPicture({ ...frame, native }, width, height)!;
      output.push({ ...frame, data, native: { ...native, rgba: data } });
    }
    outputBytes = 0; // Returned frames retain their reservation.
    return output;
  } finally {
    budget.releaseMemory(kernelBytes + outputBytes);
  }
}
