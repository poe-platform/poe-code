import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function boxblur(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const keys = ["lr", "lp", "cr", "cp", "ar", "ap"];
  const names = ["luma_radius", "luma_power", "chroma_radius", "chroma_power", "alpha_radius", "alpha_power"];
  const radii = ["2", "", ""], powers = [2, -1, -1];
  let enable: string | undefined;
  for (const [index, option] of (argument ? argument.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? keys[index] : option.slice(0, separator).trim();
    const value = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "enable") { enable = value; continue; }
    const slot = key === undefined ? -1 : Math.max(keys.indexOf(key), names.indexOf(key));
    if (slot < 0) throw new Error(`boxblur: unsupported option ${key ?? option}`);
    if (!value) throw new Error(`boxblur: invalid ${key}`);
    if (slot % 2 === 0) radii[slot / 2] = value;
    else {
      const power = parseFilterExpression(value, "boxblur", {});
      if (!Number.isSafeInteger(power) || power < (slot === 1 ? 0 : -1) || power > 2147483647) throw new Error("boxblur: invalid power");
      powers[(slot - 1) / 2] = power;
    }
  }
  for (let i = 1; i < 3; i++) {
    if (!radii[i]) radii[i] = radii[0]!;
    if (powers[i] === -1) powers[i] = powers[0]!;
  }
  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0, work = 0;
  try {
    for (const [n, frame] of frames.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        [0, 4, 5, 8, 12, 13, 14, 33, 71, 79, 111].includes(source.format) ? source : undefined;
      const gray = native ? native.format === 8 : pixelFormat === "gray" || pixelFormat === "gray8";
      if (!native && !gray) throw new Error("boxblur: requires 8-bit grayscale or retained planar YUV or GBR input");
      const planeCount = gray ? 1 : native && [33, 79, 111].includes(native.format) ? 4 : 3;
      const hsub = native && [0, 4, 12, 13, 33].includes(native.format) ? 2 : 1;
      const vsub = native && [0, 12, 33].includes(native.format) ? 2 : 1;
      const cw = Math.ceil(frame.width / hsub), ch = Math.ceil(frame.height / vsub);
      const radius = radii.map((expression, plane) => {
        if (planeCount === 1 && plane > 0 || planeCount < 4 && plane === 2) return 0;
        const value = Math.trunc(parseFilterExpression(expression, "boxblur", {
          w: frame.width, h: frame.height, cw, ch, hsub, vsub
        }));
        if (!Number.isSafeInteger(value) || value < 0 || value > Math.min(plane === 1 ? cw : frame.width, plane === 1 ? ch : frame.height) / 2) {
          throw new Error("boxblur: invalid radius");
        }
        return value;
      });
      if (radius.every((value, i) => !value || !powers[i]) || (enable !== undefined &&
          Math.abs(parseFilterExpression(enable, "boxblur enable", { n, t: frame.ptsSeconds, w: frame.width, h: frame.height })) < 0.5)) {
        output.push(frame); continue;
      }
      budget.recordFrame(frame.width, frame.height);
      const input = native?.pixels ?? frame.data;
      const outputBytes = input.length + (native ? frame.data.length : 0);
      const scratchBytes = Math.max(frame.width, frame.height) * 2;
      retainedBytes += outputBytes;
      try {
        budget.allocateMemory(outputBytes + scratchBytes);
        const pixels = new Uint8Array(input.length);
        for (let start = 0; start < input.length; start += 16384) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          pixels.set(input.subarray(start, start + 16384), start);
        }
        let lineInput = new Uint8Array(scratchBytes / 2), lineOutput = new Uint8Array(scratchBytes / 2);
        let offset = 0;
        for (let plane = 0; plane < planeCount; plane++) {
          const chroma = plane === 1 || plane === 2, slot = chroma ? 1 : plane === 3 ? 2 : 0;
          const width = chroma ? cw : frame.width, height = chroma ? ch : frame.height;
          const start = offset, stride = native ? 1 : 4;
          offset += width * height;
          const r = radius[slot]!, power = powers[slot]!;
          if (!r || !power) continue;
          const divisor = r * 2 + 1, reciprocal = Math.floor((65536 + divisor / 2) / divisor);
          // Repeated horizontal passes precede vertical passes. Lines are independent,
          // so two line buffers suffice regardless of frame size or pass count.
          for (const vertical of [false, true]) {
            const length = vertical ? height : width, lines = vertical ? width : height;
            const step = vertical ? width * stride : stride;
            for (let line = 0; line < lines; line++) {
              const base = start + (vertical ? line : line * width) * stride;
              for (let position = 0; position < length; position++) {
                lineInput[position] = pixels[base + position * step]!;
                if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              }
              for (let pass = 0; pass < power; pass++) {
                // Reflect edge samples, including the boundary pixel.
                const sample = (position: number) => lineInput[position < 0 ? -position - 1 : position >= length ? 2 * length - position - 1 : position]!;
                let sum = 0;
                for (let i = -r; i <= r; i++) {
                  sum += sample(i);
                  if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
                }
                for (let position = 0; position < length; position++) {
                  lineOutput[position] = Math.floor((sum * reciprocal + 32768) / 65536);
                  sum += sample(position + r + 1) - sample(position - r);
                  if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
                }
                [lineInput, lineOutput] = [lineOutput, lineInput];
              }
              for (let position = 0; position < length; position++) {
                const index = base + position * step, value = lineInput[position]!;
                pixels[index] = value;
                if (!native) { pixels[index + 1] = pixels[index + 2] = value; pixels[index + 3] = 255; }
                if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              }
            }
          }
        }
        if (native && (native.format === 71 || native.format === 111)) {
          const data = new Uint8Array(frame.data.length);
          const planeSize = frame.width * frame.height;
          for (let pixel = 0; pixel < planeSize; pixel++) {
            if (pixel % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            data[pixel * 4] = pixels[planeSize * 2 + pixel]!;
            data[pixel * 4 + 1] = pixels[pixel]!;
            data[pixel * 4 + 2] = pixels[planeSize + pixel]!;
            data[pixel * 4 + 3] = native.format === 111 ? pixels[planeSize * 3 + pixel]! : 255;
          }
          output.push({ ...frame, data, native: { ...native, pixels, rgba: data } });
        } else if (native) {
          const filtered = { ...native, pixels };
          const conversionBytes = pixels.length + frame.data.length + 128;
          try {
            budget.allocateMemory(conversionBytes);
            const data = scaleVideoPicture({ ...frame, native: filtered }, frame.width, frame.height)!;
            output.push({ ...frame, data, native: { ...filtered, rgba: data } });
          } finally { budget.releaseMemory(conversionBytes); }
        } else {
          const filtered = { ...frame, data: pixels };
          delete filtered.native;
          output.push(filtered);
        }
      } finally { budget.releaseMemory(scratchBytes); }
    }
    retainedBytes = 0;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
