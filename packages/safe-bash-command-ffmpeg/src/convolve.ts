import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function convolve(
  inputs: MediaVideoFrame[][], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { planes: 7, impulse: 1, noise: 1e-7, shortest: 0, eof_action: 0, repeatlast: 1 };
  const keys = ["planes", "impulse", "noise", "eof_action", "shortest", "repeatlast"] as const;
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const equal = part.indexOf("=");
    const key = equal < 0 ? keys[position++] : part.slice(0, equal).trim();
    if (key !== "planes" && key !== "impulse" && key !== "noise" && key !== "shortest" && key !== "eof_action" && key !== "repeatlast") throw new Error(`convolve: unsupported option ${key}`);
    if (equal >= 0) position = keys.indexOf(key) + 1;
    const text = (equal < 0 ? part : part.slice(equal + 1)).trim();
    const value = parseFilterExpression(text, "convolve", key === "impulse" ? { first: 0, all: 1 } :
      key === "eof_action" ? { repeat: 0, endall: 1, pass: 2 } : {});
    if (!text || !Number.isFinite(value) || value < 0 || value > (key === "planes" ? 15 : key === "eof_action" ? 2 : 1) ||
        key !== "noise" && !Number.isInteger(value)) throw new Error(`convolve: invalid ${key}`);
    options[key] = value;
  }
  const [main, impulses] = inputs;
  if (inputs.length !== 2 || !main || !impulses?.length) throw new Error("convolve: requires two video inputs");
  const pass = !options.repeatlast || options.eof_action === 2;
  const stop = options.shortest || !pass && options.eof_action === 1;
  let retained = 0;
  try {
    const output: MediaVideoFrame[] = [];
    const count = stop ? Math.min(main.length, impulses.length) : main.length;
    for (let index = 0; index < count; index++) {
      const frame = main[index]!;
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (pass && index >= impulses.length) { output.push(frame); continue; }
      const impulse = impulses[options.impulse ? Math.min(index, impulses.length - 1) : 0]!;
      const { width, height } = frame, size = width * height;
      if (width % 2 || height % 2 || impulse.width !== width || impulse.height !== height ||
          options.impulse && (index < impulses.length && Math.abs(impulse.ptsSeconds - frame.ptsSeconds) > 1e-9 ||
            Math.abs(impulse.durationSeconds - frame.durationSeconds) > 1e-9)) {
        throw new Error("convolve: requires matching even dimensions and frame timing");
      }
      for (const input of [frame, impulse]) {
        const native = input.native;
        if (!native || native.rgba !== input.data || native.width !== width || native.height !== height ||
            native.format !== 5 || native.pixels.length !== size * 3) {
          throw new Error("convolve: requires retained 8-bit YUV444P input");
        }
      }
      if (!(options.planes & 7)) { output.push(frame); continue; }
      budget.recordFrame(width, height);
      const bytes = size * 7;
      retained += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(size * 3), data = new Uint8Array(size * 4);
      for (let plane = 0; plane < 3; plane++) {
        const offset = plane * size, selected = options.planes & (1 << plane);
        let point = -1;
        if (selected) {
          for (let start = 0; start < size; start += 4096) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            for (let i = start; i < Math.min(start + 4096, size); i++) {
              if (!impulse.native!.pixels[offset + i]) continue;
              if (point !== -1) throw new Error("convolve: requires a single nonzero impulse sample per selected plane");
              point = i;
            }
          }
          if (point === -1) throw new Error("convolve: selected impulse plane has zero mass");
        }
        // A normalized point kernel is exactly a circular translation. Evaluate
        // it directly, without allocating spectra or introducing FFT roundoff.
        const dx = point % width - width / 2, dy = Math.floor(point / width) - height / 2;
        for (let start = 0; start < size; start += 4096) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          for (let i = start; i < Math.min(start + 4096, size); i++) {
            if (!selected) { pixels[offset + i] = frame.native!.pixels[offset + i]!; continue; }
            const x = i % width, y = Math.floor(i / width);
            const shifted = ((y - dy + height) % height) * width + (x - dx + width) % width;
            const noise = ((y + height / 2) % height) * width + (x + width / 2) % width;
            const value = frame.native!.pixels[offset + shifted]! + Math.fround(options.noise) * frame.native!.pixels[offset + noise]!;
            pixels[offset + i] = Math.max(0, Math.min(255, Math.trunc(value)));
          }
        }
      }
      // Convert a bounded number of pixels per turn, retaining the exact YUV
      // samples for raw output and subsequent plane filters.
      const chunkSize = Math.min(size, 4096), scratch = chunkSize * 14 + 128;
      try {
        budget.allocateMemory(scratch);
        const chunkPixels = new Uint8Array(chunkSize * 3);
        for (let start = 0; start < size; start += chunkSize) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          const count = Math.min(chunkSize, size - start);
          for (let plane = 0; plane < 3; plane++) {
            chunkPixels.set(pixels.subarray(plane * size + start, plane * size + start + count), plane * count);
          }
          const rgba = data.subarray(start * 4, (start + count) * 4);
          const native = { ...frame.native!, width: count, height: 1, pixels: chunkPixels.subarray(0, count * 3), rgba };
          rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native }, count, 1)!);
          signal?.throwIfAborted(); budget.checkCpu();
        }
      } finally { budget.releaseMemory(scratch); }
      output.push({ ...frame, data, native: { ...frame.native!, pixels, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(retained); }
}
