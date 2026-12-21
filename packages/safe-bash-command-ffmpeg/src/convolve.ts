import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function convolve(
  inputs: MediaVideoFrame[][], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal,
  filter: "convolve" | "deconvolve" = "convolve"
): Promise<MediaVideoFrame[]> {
  const options = { planes: 7, impulse: 1, noise: 1e-7, shortest: 0, eof_action: 0, repeatlast: 1, ts_sync_mode: 0 };
  const keys = ["planes", "impulse", "noise", "eof_action", "shortest", "repeatlast", "ts_sync_mode"] as const;
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const equal = part.indexOf("=");
    const key = equal < 0 ? keys[position++] : part.slice(0, equal).trim();
    if (key !== "planes" && key !== "impulse" && key !== "noise" && key !== "shortest" && key !== "eof_action" && key !== "repeatlast" && key !== "ts_sync_mode") throw new Error(`${filter}: unsupported option ${key}`);
    if (equal >= 0) position = keys.indexOf(key) + 1;
    const text = (equal < 0 ? part : part.slice(equal + 1)).trim();
    const value = parseFilterExpression(text, filter, key === "impulse" ? { first: 0, all: 1 } :
      key === "eof_action" ? { repeat: 0, endall: 1, pass: 2 } : key === "ts_sync_mode" ? { default: 0, nearest: 1 } : {});
    if (!text || !Number.isFinite(value) || value < 0 || value > (key === "planes" ? 15 : key === "eof_action" ? 2 : 1) ||
        key !== "noise" && !Number.isInteger(value)) throw new Error(`${filter}: invalid ${key}`);
    options[key] = value;
  }
  const inverse = filter === "deconvolve";
  const [main, impulses] = inputs;
  if (inputs.length !== 2 || !main || !impulses?.length) throw new Error(`${filter}: requires two video inputs`);
  const pass = !options.repeatlast || options.eof_action === 2;
  const stop = options.shortest || !pass && options.eof_action === 1;
  const lastImpulsePts = impulses.at(-1)!.ptsSeconds;
  let retained = 0, impulseIndex = -1;
  try {
    const output: MediaVideoFrame[] = [];
    for (let index = 0; index < main.length || !stop && !pass && impulseIndex + 1 < impulses.length; index++) {
      const frame = main[index] ?? main.at(-1);
      if (!frame) break;
      // Main timestamps drive output until EOF. Remaining impulse timestamps
      // then drive repetitions of the final main picture.
      const timing = main[index] ?? impulses[impulseIndex + 1]!;
      if (stop && timing.ptsSeconds > lastImpulsePts + 1e-9) break;
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      while (impulses[impulseIndex + 1]) {
        const next = impulses[impulseIndex + 1]!, previous = impulses[impulseIndex];
        // A midpoint tie retains the earlier impulse.
        if (next.ptsSeconds > timing.ptsSeconds + 1e-9 && !(options.ts_sync_mode && previous &&
            next.ptsSeconds - timing.ptsSeconds < timing.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
        impulseIndex++;
        if (impulseIndex % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      signal?.throwIfAborted();
      if (pass && timing.ptsSeconds > lastImpulsePts + 1e-9) { output.push(frame); continue; }
      if (impulseIndex < 0) continue;
      const impulse = impulses[options.impulse ? impulseIndex : 0]!;
      const { width, height } = frame, size = width * height;
      if (width % 2 || height % 2 || impulse.width !== width || impulse.height !== height) {
        throw new Error(`${filter}: requires matching even dimensions`);
      }
      for (const input of [frame, impulse]) {
        const native = input.native;
        if (!native || native.rgba !== input.data || native.width !== width || native.height !== height ||
            native.format !== 5 || native.pixels.length !== size * 3) {
          throw new Error(`${filter}: requires retained 8-bit YUV444P input`);
        }
      }
      if (!(options.planes & 7)) {
        if (index < main.length) output.push(frame);
        else {
          budget.recordFrame(width, height);
          retained += 136;
          budget.allocateMemory(136);
          output.push({ ...frame, ptsSeconds: timing.ptsSeconds });
        }
        continue;
      }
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
              if (point !== -1) throw new Error(`${filter}: requires a single nonzero impulse sample per selected plane`);
              point = i;
            }
          }
          if (point === -1) throw new Error(`${filter}: selected impulse plane has zero mass`);
        }
        // A normalized point kernel is exactly a circular translation. Evaluate
        // it directly, reversing the shift for deconvolution, without allocating
        // spectra or introducing FFT roundoff.
        const direction = inverse ? -1 : 1;
        const dx = direction * (point % width - width / 2), dy = direction * (Math.floor(point / width) - height / 2);
        for (let start = 0; start < size; start += 4096) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          for (let i = start; i < Math.min(start + 4096, size); i++) {
            if (!selected) { pixels[offset + i] = frame.native!.pixels[offset + i]!; continue; }
            const x = i % width, y = Math.floor(i / width);
            const shifted = ((y - dy + height) % height) * width + (x - dx + width) % width;
            const noise = ((y + height / 2) % height) * width + (x + width / 2) % width;
            const value = inverse
              ? frame.native!.pixels[offset + shifted]! / (1 + Math.fround(options.noise))
              : frame.native!.pixels[offset + shifted]! + Math.fround(options.noise) * frame.native!.pixels[offset + noise]!;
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
      output.push({ ...frame, ptsSeconds: timing.ptsSeconds, data, native: { ...frame.native!, pixels, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(retained); }
}
