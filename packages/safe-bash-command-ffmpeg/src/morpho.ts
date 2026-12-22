import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import { parseFilterExpression } from "./filter-expression.js";

export async function morpho(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { mode: 0, planes: 7, structure: 1, eof_action: 0, shortest: 0, ts_sync_mode: 0 };
  const keys = Object.keys(options) as (keyof typeof options)[];
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : keys.find(key => key === part.slice(0, separator).trim());
    if (!key) throw new Error("morpho: unsupported option");
    if (separator >= 0) position = keys.indexOf(key) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "shortest") {
      options.shortest = Number(parseFilterBoolean(text, "morpho: invalid shortest"));
      continue;
    }
    const constants = key === "mode" ? { erode: 0, dilate: 1, open: 2, close: 3, gradient: 4, tophat: 5, blackhat: 6 } : key === "structure" ? { first: 0, all: 1 } : key === "eof_action" ? { repeat: 0, endall: 1 } : key === "ts_sync_mode" ? { default: 0, nearest: 1 } : {};
    const value = parseFilterExpression(text, `morpho: ${key}`, constants);
    const maximum = key === "planes" ? 15 : key === "mode" ? 6 : 1;
    if (!text || !Number.isInteger(value) || value < 0 || value > maximum) throw new Error(`morpho: unsupported ${key}`);
    options[key] = value;
  }
  const stop = options.shortest || options.eof_action === 1;
  if (stop && !reference.length) return [];
  if (main.length && !reference.length) {
    throw new Error("morpho: requires a structure frame");
  }
  const opening = options.mode === 2 || options.mode === 5;
  const closing = options.mode === 3 || options.mode === 6;
  const twoPass = opening || closing;
  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0, referenceIndex = -1;
  try {
    for (let index = 0; index < main.length || !stop && referenceIndex + 1 < reference.length; index++) {
      const frame = main[index] ?? main.at(-1);
      if (!frame) break;
      // Main timestamps drive output until EOF; remaining structure frames then
      // drive repetitions of the final main picture.
      const timing = main[index] ?? reference[referenceIndex + 1]!;
      if (stop && timing.ptsSeconds > reference.at(-1)!.ptsSeconds + 1e-9) break;
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      while (reference[referenceIndex + 1]) {
        const next = reference[referenceIndex + 1]!, previous = reference[referenceIndex];
        // Keep the preceding structure on a nearest-mode midpoint tie.
        if (next.ptsSeconds > timing.ptsSeconds + 1e-9 && !(options.ts_sync_mode && previous &&
            next.ptsSeconds - timing.ptsSeconds < timing.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
        referenceIndex++;
        if (referenceIndex % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      signal?.throwIfAborted();
      if (referenceIndex < 0) continue;
      const other = reference[options.structure ? referenceIndex : 0]!;
      const source = frame.native, structure = other.native;
      if (!source || !structure || ![5, 8].includes(source.format) || source.format !== structure.format ||
          [frame, other].some(input => input.native!.rgba !== input.data ||
            input.native!.width !== input.width || input.native!.height !== input.height ||
            input.native!.pixels.length !== input.width * input.height * (source.format === 8 ? 1 : 3))) {
        throw new Error("morpho: requires matching native 8-bit gray or YUV444P inputs");
      }
      const planeCount = source.format === 8 ? 1 : 3;
      if (!(options.planes & ((1 << planeCount) - 1))) {
        if (index < main.length) output.push(frame);
        else {
          budget.recordFrame(frame.width, frame.height);
          retainedBytes += 136;
          budget.allocateMemory(136);
          output.push({ ...frame, ptsSeconds: timing.ptsSeconds });
        }
        continue;
      }
      const { width, height } = frame, size = width * height;
      const structureSize = other.width * other.height;
      const scratchBytes = structureSize * 2 * Int32Array.BYTES_PER_ELEMENT + (twoPass ? size : 0);
      budget.recordFrame(width, height);
      try {
        budget.allocateMemory(scratchBytes);
        // Reuse offsets and one intermediate plane for opening or closing.
        const offsets = new Int32Array(structureSize * 2);
        const intermediate = twoPass ? new Uint8Array(size) : undefined;
        const frameBytes = size * (planeCount + 4);
        retainedBytes += frameBytes;
        budget.allocateMemory(frameBytes);
        const pixels = new Uint8Array(source.pixels.length);
        for (let offset = 0; offset < pixels.length; offset += 4096) {
          pixels.set(source.pixels.subarray(offset, offset + 4096), offset);
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
        let work = 0;
        function* filter() {
          for (let plane = 0; plane < planeCount; plane++) {
            if (!(options.planes & (1 << plane))) continue;
            let count = 0;
            for (let y = 0; y < other.height; y++) for (let x = 0; x < other.width; x++) {
              if (structure!.pixels[plane * structureSize + y * other.width + x]! >= 128) {
                offsets[count++] = x - Math.floor((other.width - 1) / 2);
                offsets[count++] = y - Math.floor((other.height - 1) / 2);
              }
              if (++work % 4096 === 0) yield;
            }
            if (!count) continue;
            const start = plane * size;
            for (let pass = 0; pass < (intermediate ? 2 : 1); pass++) {
              const dilate = options.mode === 1 || (opening ? pass === 1 : closing && pass === 0);
              const input = pass === 1 ? intermediate! : source!.pixels;
              const inputStart = pass === 1 ? 0 : start;
              const target = intermediate && pass === 0 ? intermediate : pixels;
              const targetStart = intermediate && pass === 0 ? 0 : start;
              for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
                let value = dilate ? 0 : 255, maximum = 0;
                for (let point = 0; point < count; point += 2) {
                  const nx = x + offsets[point]!, ny = y + offsets[point + 1]!;
                  if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
                    const sample = input[inputStart + ny * width + nx]!;
                    value = dilate ? Math.max(value, sample) : Math.min(value, sample);
                    if (options.mode === 4) maximum = Math.max(maximum, sample);
                  }
                  if (++work % 4096 === 0) yield;
                }
                if (options.mode === 5 && pass === 1) value = Math.max(0, source!.pixels[start + y * width + x]! - value);
                if (options.mode === 6 && pass === 1) value = Math.max(0, value - source!.pixels[start + y * width + x]!);
                target[targetStart + y * width + x] = options.mode === 4 ? maximum - value : value;
              }
            }
          }
        }
        for (const ignored of filter()) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
        const native = { ...source, pixels };
        const data = scaleVideoPicture({ ...frame, native }, width, height)!;
        output.push({ ...frame, ptsSeconds: timing.ptsSeconds, data, native: { ...native, rgba: data } });
      } finally { budget.releaseMemory(scratchBytes); }
    }
    retainedBytes = 0;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
