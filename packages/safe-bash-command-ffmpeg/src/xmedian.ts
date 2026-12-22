import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import { parseFilterExpression } from "./filter-expression.js";

export function parseXmedianOptions(argument: string) {
  const defaults = { inputs: 3, planes: 15, percentile: 0.5, eof_action: 0, shortest: 0, ts_sync_mode: 0 };
  const values = { ...defaults };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const equal = part.indexOf("=");
    const key = equal < 0 ? Object.keys(values)[index] : part.slice(0, equal).trim();
    if (key === "shortest") {
      values.shortest = Number(parseFilterBoolean(part.slice(equal + 1).trim(), "xmedian: invalid shortest"));
      continue;
    }
    if (key !== "inputs" && key !== "planes" && key !== "percentile" && key !== "eof_action" && key !== "ts_sync_mode") throw new Error(`xmedian: unsupported option ${key}`);
    const min = key === "inputs" ? 3 : 0;
    const max = key === "inputs" ? 255 : key === "planes" ? 15 : 1;
    const value = parseFilterExpression(equal < 0 ? part : part.slice(equal + 1), "xmedian", {
      min, max, default: defaults[key], ...(key === "eof_action" ? { repeat: 0, endall: 1 } : key === "ts_sync_mode" ? { default: 0, nearest: 1 } : {})
    });
    if (!Number.isFinite(value) || value < min || value > max || (key === "eof_action" || key === "ts_sync_mode") && !Number.isInteger(value)) throw new RangeError(`xmedian: ${key} must be between ${min} and ${max}`);
    values[key] = key === "percentile" ? Math.fround(value)
      : value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
  }
  return values;
}

export async function xmedian(
  inputs: MediaVideoFrame[][], options: ReturnType<typeof parseXmedianOptions>,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  signal?.throwIfAborted(); budget.checkCpu();
  const count = options.inputs;
  if (inputs.length !== count) throw new Error(`xmedian: expected ${count} video inputs`);
  const stop = options.shortest || options.eof_action === 1;
  const output: MediaVideoFrame[] = [];
  if (inputs.some(frames => !frames.length)) return output;
  const end = stop ? Math.min(...inputs.map(frames => {
    const last = frames.at(-1)!;
    return last.ptsSeconds + last.durationSeconds;
  })) : Infinity;
  const center = Math.floor(count / 2);
  const rank = Math.max(count % 2 ? 0 : 1, Math.min(count - 1, Math.trunc(Math.fround(2 * center * options.percentile))));
  const sampleWork = count * (1 + Math.ceil(Math.log2(count)));
  const scratchBytes = count * (1 + Int32Array.BYTES_PER_ELEMENT);
  let retained = 0;
  try {
    budget.allocateMemory(scratchBytes);
    const samples = new Uint8Array(count);
    const indices = new Int32Array(count).fill(-1);
    let work = 0;
    // Every input drives framesync, so both sync modes use the union of timestamps.
    // Keep only one cursor per input instead of materializing a merged timeline.
    while (true) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      let ptsSeconds = Infinity;
      for (let input = 0; input < count; input++) {
        const frames = inputs[input]!;
        const next = frames[indices[input]! + 1];
        if (!next) continue;
        if (!Number.isFinite(next.ptsSeconds) || indices[input]! >= 0 && next.ptsSeconds < frames[indices[input]!]!.ptsSeconds) {
          throw new Error("xmedian: input timestamps must be finite and ordered");
        }
        ptsSeconds = Math.min(ptsSeconds, next.ptsSeconds);
      }
      if (!Number.isFinite(ptsSeconds) || ptsSeconds >= end - 1e-9) break;
      for (let input = 0; input < count; input++) {
        const next = inputs[input]![indices[input]! + 1];
        if (next && next.ptsSeconds <= ptsSeconds + 1e-9) indices[input] = indices[input]! + 1;
      }
      if (indices.some(index => index < 0)) continue;
      const frame = inputs[0]![indices[0]!]!;
      const { width, height } = frame;
      const area = width * height;
      const native = frame.native;
      const planes = native?.format === 5 ? 3 : 1;
      if (inputs.some((frames, input) => {
        const source = frames[indices[input]!]!;
        return source.width !== width || source.height !== height;
      })) throw new Error("xmedian: inputs must have matching dimensions");
      if (inputs.some((frames, input) => {
        const source = frames[indices[input]!]!;
        return !source.native || ![5, 8].includes(source.native.format) || source.native.format !== native?.format ||
          source.native.rgba !== source.data || source.native.width !== width || source.native.height !== height ||
          source.native.pixels.length !== area * planes;
      })) throw new Error("xmedian: requires retained 8-bit grayscale or YUV444P inputs");
      budget.recordFrame(width, height);
      retained += area * (planes + 4);
      budget.allocateMemory(area * (planes + 4));
      const pixels = new Uint8Array(area * planes);
      for (let plane = 0; plane < planes; plane++) {
        const enabled = (options.planes & (1 << plane)) !== 0;
        for (let i = plane * area; i < (plane + 1) * area; i++) {
          if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          work += enabled ? sampleWork : 1;
          if (!enabled) { pixels[i] = inputs[center]![indices[center]!]!.native!.pixels[i]!; continue; }
          for (let input = 0; input < count; input++) samples[input] = inputs[input]![indices[input]!]!.native!.pixels[i]!;
          samples.sort();
          pixels[i] = count % 2 ? samples[rank]! : (samples[rank]! + samples[rank - 1]!) >> 1;
        }
      }
      const filtered = { ...native!, pixels };
      // The converter also copies source planes and RGBA output into linear memory.
      const scratch = area * (planes + 4) + 128;
      let data: Uint8Array;
      try {
        budget.allocateMemory(scratch);
        signal?.throwIfAborted(); budget.checkCpu();
        data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
        signal?.throwIfAborted(); budget.checkCpu();
      } finally { budget.releaseMemory(scratch); }
      output.push({ ...frame, ptsSeconds, data, native: { ...filtered, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(scratchBytes + retained); }
}
