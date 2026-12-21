import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function varblur(
  main: MediaVideoFrame[], radiusMap: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { min_r: 0, max_r: 8, planes: 15, eof_action: 0, shortest: 0, repeatlast: 1 };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["min_r", "max_r", "planes", "eof_action", "shortest", "repeatlast"][index] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key !== "min_r" && key !== "max_r" && key !== "planes" && key !== "eof_action" && key !== "shortest" && key !== "repeatlast") throw new Error(`varblur: unsupported option ${key}`);
    const value = key === "eof_action" && text === "endall" ? 1 :
      key === "eof_action" && text === "repeat" ? 0 : key === "eof_action" && text === "pass" ? 2 : Number(text);
    const min = key === "max_r" ? 1 : 0;
    const max = key === "min_r" ? 254 : key === "max_r" ? 255 : key === "planes" ? 15 : key === "eof_action" ? 2 : 1;
    if (!text || !Number.isInteger(value) || value < min || value > max) throw new Error(`varblur: invalid ${key}`);
    options[key] = value;
  }
  options.max_r = Math.max(options.max_r, options.min_r + 1);
  const stop = options.shortest || options.eof_action === 1;
  const pass = options.eof_action === 2 || !options.repeatlast;
  if (!stop && !pass && main.length && !radiusMap.length) throw new Error("varblur: requires a radius map");
  const output: MediaVideoFrame[] = [];
  const minRadius = 2 * options.min_r + 1;
  const scale = Math.fround(2 * (options.max_r - options.min_r) / 255);
  const count = stop ? Math.min(main.length, radiusMap.length) : main.length;
  for (let index = 0; index < count; index++) {
    const frame = main[index]!;
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    if (pass && index >= radiusMap.length) { output.push(frame); continue; }
    const other = radiusMap[Math.min(index, radiusMap.length - 1)]!;
    const { width, height } = frame;
    if (width !== other.width || height !== other.height) throw new Error("varblur: inputs must have matching dimensions");
    // After secondary EOF, reuse its pixels without changing the main timing.
    if (index < radiusMap.length && Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
        Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
      throw new Error("varblur: inputs must have matching timestamps and frame durations");
    }
    const planes = frame.native?.format === 5 ? 3 : 1;
    if ([frame, other].some(input => !input.native || ![5, 8].includes(input.native.format) ||
        input.native.format !== frame.native?.format ||
        input.native.rgba !== input.data || input.native.width !== width || input.native.height !== height ||
        input.native.pixels.length !== width * height * planes)) {
      throw new Error("varblur: requires matching native 8-bit gray or YUV444P inputs");
    }
    if (!(options.planes & ((1 << planes) - 1))) { output.push(frame); continue; }
    if (width < 2 || height < 2) throw new Error("varblur: requires dimensions of at least 2x2");
    const source = frame.native!;
    const radiusPixels = other.native!.pixels;
    budget.recordFrame(width, height);
    const size = width * height;
    budget.allocateMemory(size * (planes + 4));
    const pixels = new Uint8Array(size * planes);
    const data = new Uint8Array(size * 4);
    const scratchBytes = width * height * Uint32Array.BYTES_PER_ELEMENT;
    budget.allocateMemory(scratchBytes);
    try {
      const sums = new Uint32Array(width * height);
      for (let plane = 0; plane < planes; plane++) {
        const base = plane * size;
        if (!(options.planes & (1 << plane))) {
          for (let start = 0; start < size; start += 4096) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            pixels.set(source.pixels.subarray(base + start, base + Math.min(start + 4096, size)), base + start);
          }
          continue;
        }
        let work = 0;
        // Exclusive summed-area coordinates match the native filter's clipped boxes.
        for (let y = 1; y < height; y++) {
          let row = 0;
          for (let x = 1; x < width; x++) {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            row += source.pixels[base + (y - 1) * width + x - 1]!;
            sums[y * width + x] = sums[(y - 1) * width + x]! + row;
          }
        }
        const average = (x: number, y: number, radius: number) => {
          const left = Math.max(0, x - radius), right = Math.min(width - 1, x + radius);
          const top = Math.max(0, y - radius), bottom = Math.min(height - 1, y + radius);
          const sum = (sums[bottom * width + right]! + sums[top * width + left]! -
            sums[bottom * width + left]! - sums[top * width + right]!) >>> 0;
          return Math.floor(sum / ((right - left) * (bottom - top)));
        };
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const radius = Math.fround(minRadius + Math.fround(Math.max(0, 2 * radiusPixels[base + offset]! + 1 - minRadius) * scale));
          const lowerRadius = Math.floor(radius);
          const first = average(offset % width, Math.floor(offset / width), lowerRadius);
          const second = average(offset % width, Math.floor(offset / width), lowerRadius + 1);
          const value = Math.fround(first + Math.fround((second - first) * (radius - lowerRadius)));
          const lower = Math.floor(value);
          const rounded = value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
          pixels[base + offset] = rounded;
          if (planes === 1) {
            data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = rounded;
            data[offset * 4 + 3] = 255;
          }
        }
      }
    } finally { budget.releaseMemory(scratchBytes); }
    if (planes === 3) {
      // Convert bounded chunks while retaining exact planar samples for raw output.
      const chunkSize = Math.min(size, 4096), scratch = chunkSize * 14 + 128;
      budget.allocateMemory(scratch);
      try {
        const chunkPixels = new Uint8Array(chunkSize * 3);
        for (let start = 0; start < size; start += chunkSize) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          const count = Math.min(chunkSize, size - start);
          for (let plane = 0; plane < 3; plane++) {
            chunkPixels.set(pixels.subarray(plane * size + start, plane * size + start + count), plane * count);
          }
          const rgba = data.subarray(start * 4, (start + count) * 4);
          const native = { ...source, width: count, height: 1, pixels: chunkPixels.subarray(0, count * 3), rgba };
          rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native }, count, 1)!);
          signal?.throwIfAborted(); budget.checkCpu();
        }
      } finally { budget.releaseMemory(scratch); }
    }
    output.push({ ...frame, data, native: { ...source, pixels, rgba: data } });
  }
  return output;
}
