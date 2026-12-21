import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function guided(
  main: MediaVideoFrame[], reference: MediaVideoFrame[] | undefined, argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { radius: 3, eps: 0.01, mode: 0, sub: 4, guidance: 0, planes: 1 };
  const keys = Object.keys(options) as (keyof typeof options)[];
  const bounds = [[1, 20], [0, 1], [0, 1], [2, 64], [0, 1], [0, 15]];
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : keys.find(key => key === part.slice(0, separator).trim());
    if (!key) throw new Error("guided: unsupported option");
    if (separator >= 0) position = keys.indexOf(key) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const [min, max] = bounds[keys.indexOf(key)]!;
    const constants = key === "mode" ? { basic: 0, fast: 1 } : key === "guidance" ? { off: 0, on: 1 } : {};
    const value = parseFilterExpression(text, "guided", { ...constants, min: min!, max: max!, default: options[key] });
    if (!text || !Number.isFinite(value) || value < min! || value > max! || (key !== "eps" && !Number.isInteger(value))) {
      throw new Error(`guided: invalid ${key}`);
    }
    options[key] = key === "eps" ? Math.fround(value) : value;
  }
  if (options.guidance !== Number(reference !== undefined)) throw new Error("guided: guidance=on requires two video inputs; guidance=off requires one");
  reference ??= main;
  if (main.length !== reference.length) throw new Error("guided: inputs must have matching frame counts");
  const sub = options.mode ? options.sub : 1;
  const radius = Math.max(1, Math.floor(options.radius / sub));
  const boxSize = (2 * radius + 1) ** 2;
  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0;
  try {
    for (const [index, frame] of main.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const other = reference[index]!;
      const { width, height } = frame, size = width * height;
      if (width !== other.width || height !== other.height) throw new Error("guided: inputs must have matching dimensions");
      if (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("guided: inputs must have matching timestamps and frame durations");
      }
      if ([frame, other].some(input => !input.native || input.native.format !== 5 ||
          input.native.rgba !== input.data || input.native.width !== width || input.native.height !== height ||
          input.native.pixels.length !== size * 3)) {
        throw new Error("guided: requires native 8-bit YUV444P inputs");
      }
      if (!(options.planes & 7)) { output.push(frame); continue; }
      const w = Math.ceil(width / sub), h = Math.ceil(height / sub), count = w * h;
      // Six float planes are reused for normalized inputs, moments, and coefficients.
      const scratchBytes = count * 6 * Float32Array.BYTES_PER_ELEMENT;
      budget.recordFrame(width, height);
      try {
        budget.allocateMemory(scratchBytes);
        const input = new Float32Array(count), target = new Float32Array(count);
        const meanI = new Float32Array(count), meanP = new Float32Array(count);
        const meanII = new Float32Array(count), meanIP = new Float32Array(count);
        retainedBytes += size * 7;
        budget.allocateMemory(size * 7);
        const pixels = new Uint8Array(size * 3);
        let work = 0;
        function* filter(plane: number) {
          const offset = plane * size;
          for (let i = 0; i < count; i++) {
            const source = offset + Math.floor(i / w) * sub * width + (i % w) * sub;
            input[i] = frame.native!.pixels[source]! / 255;
            target[i] = other.native!.pixels[source]! / 255;
            if (++work % 4096 === 0) yield;
          }
          // Preserve row-major float accumulation: reassociating a box sum changes bytes.
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            let sumI = 0, sumP = 0, sumII = 0, sumIP = 0;
            for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
              const at = Math.max(0, Math.min(h - 1, y + dy)) * w + Math.max(0, Math.min(w - 1, x + dx));
              const i = input[at]!, p = target[at]!;
              sumI = Math.fround(sumI + i); sumP = Math.fround(sumP + p);
              sumII = Math.fround(sumII + Math.fround(i * i));
              sumIP = Math.fround(sumIP + Math.fround(i * p));
              work += 4;
              if (work % 4096 < 4) yield;
            }
            const at = y * w + x;
            meanI[at] = sumI / boxSize; meanP[at] = sumP / boxSize;
            meanII[at] = sumII / boxSize; meanIP[at] = sumIP / boxSize;
          }
          for (let i = 0; i < count; i++) {
            const variance = Math.fround(meanII[i]! - Math.fround(meanI[i]! * meanI[i]!));
            const covariance = Math.fround(meanIP[i]! - Math.fround(meanI[i]! * meanP[i]!));
            input[i] = covariance / Math.fround(variance + options.eps);
            target[i] = Math.fround(meanP[i]! - Math.fround(input[i]! * meanI[i]!));
            if (++work % 4096 === 0) yield;
          }
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            let sumA = 0, sumB = 0;
            for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
              const at = Math.max(0, Math.min(h - 1, y + dy)) * w + Math.max(0, Math.min(w - 1, x + dx));
              sumA = Math.fround(sumA + input[at]!); sumB = Math.fround(sumB + target[at]!);
              work += 2;
              if (work % 4096 < 2) yield;
            }
            meanI[y * w + x] = sumA / boxSize; meanP[y * w + x] = sumB / boxSize;
          }
          for (let i = 0; i < size; i++) {
            const at = Math.floor(Math.floor(i / width) / sub) * w + Math.floor((i % width) / sub);
            // Uint8 storage truncates and retains the low byte, including overshoots.
            pixels[offset + i] = Math.fround(Math.fround(meanI[at]! * frame.native!.pixels[offset + i]!) + Math.fround(meanP[at]! * 255));
            if (++work % 4096 === 0) yield;
          }
        }
        for (let offset = 0; offset < pixels.length; offset += 16384) {
          pixels.set(frame.native!.pixels.subarray(offset, offset + 16384), offset);
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
        for (let plane = 0; plane < 3; plane++) {
          if (!(options.planes & (1 << plane))) continue;
          for (const ignored of filter(plane)) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          }
        }
        const native = { ...frame.native!, pixels };
        const data = scaleVideoPicture({ ...frame, native }, width, height)!;
        output.push({ ...frame, data, native: { ...native, rgba: data } });
      } finally { budget.releaseMemory(scratchBytes); }
    }
    retainedBytes = 0;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
