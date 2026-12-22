import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import { parseFilterExpression } from "./filter-expression.js";

export function parseXmedianOptions(argument: string) {
  const defaults = { inputs: 3, planes: 15, percentile: 0.5, eof_action: 0, shortest: 0 };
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
    if (key !== "inputs" && key !== "planes" && key !== "percentile" && key !== "eof_action") throw new Error(`xmedian: unsupported option ${key}`);
    const min = key === "inputs" ? 3 : 0;
    const max = key === "inputs" ? 255 : key === "planes" ? 15 : 1;
    const value = parseFilterExpression(equal < 0 ? part : part.slice(equal + 1), "xmedian", {
      min, max, default: defaults[key], ...(key === "eof_action" ? { repeat: 0, endall: 1 } : {})
    });
    if (!Number.isFinite(value) || value < min || value > max || key === "eof_action" && !Number.isInteger(value)) throw new RangeError(`xmedian: ${key} must be between ${min} and ${max}`);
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
  const main = inputs[0]!;
  const stop = options.shortest || options.eof_action === 1;
  const frameCount = stop ? Math.min(...inputs.map(frames => frames.length)) : main.length;
  const output: MediaVideoFrame[] = [];
  if (!frameCount || inputs.some(frames => !frames.length)) return output;
  const center = Math.floor(count / 2);
  const rank = Math.max(count % 2 ? 0 : 1, Math.min(count - 1, Math.trunc(Math.fround(2 * center * options.percentile))));
  const sampleWork = count * (1 + Math.ceil(Math.log2(count)));
  let retained = 0;
  try {
    budget.allocateMemory(count);
    const samples = new Uint8Array(count);
    let work = 0;
    for (let index = 0; index < frameCount; index++) {
      const frame = main[index]!;
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const { width, height } = frame;
      const area = width * height;
      const native = frame.native;
      const planes = native?.format === 5 ? 3 : 1;
      if (inputs.some(frames => {
        const sourceIndex = Math.min(index, frames.length - 1);
        const source = frames[sourceIndex]!;
        return source.width !== width || source.height !== height ||
          Math.abs(source.ptsSeconds + (index - sourceIndex) * source.durationSeconds - frame.ptsSeconds) > 1e-9 ||
          Math.abs(source.durationSeconds - frame.durationSeconds) > 1e-9;
      })) throw new Error("xmedian: inputs must have matching dimensions, timestamps and frame durations");
      if (inputs.some(frames => {
        const sourceIndex = Math.min(index, frames.length - 1);
        const source = frames[sourceIndex]!;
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
          if (!enabled) { pixels[i] = inputs[center]![Math.min(index, inputs[center]!.length - 1)]!.native!.pixels[i]!; continue; }
          for (let input = 0; input < count; input++) samples[input] = inputs[input]![Math.min(index, inputs[input]!.length - 1)]!.native!.pixels[i]!;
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
      output.push({ ...frame, data, native: { ...filtered, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(count + retained); }
}
