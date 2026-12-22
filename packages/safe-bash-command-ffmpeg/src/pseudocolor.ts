import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { pseudocolorPresets, pseudocolorThresholds } from "./pseudocolor-presets.js";

export async function pseudocolor(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const expressions = ["val", "val", "val", "val"];
  const keys = ["c0", "c1", "c2", "c3", "index", "preset", "opacity"];
  let index = 0, opacity = 1, position = 0;
  let preset: readonly string[] | undefined;
  let thresholds: (typeof pseudocolorThresholds)[string] | undefined;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    let key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "i") key = "index";
    if (key === "p") key = "preset";
    const component = keys.indexOf(key ?? "");
    if (component < 0 || !text) throw new Error("pseudocolor: invalid option");
    if (separator >= 0) position = component + 1;
    if (component < 4) { expressions[component] = text; continue; }
    if (key === "preset") {
      if (text !== "none" && !Object.hasOwn(pseudocolorPresets, text) && !Object.hasOwn(pseudocolorThresholds, text)) throw new Error("pseudocolor: unsupported preset");
      preset = pseudocolorPresets[text];
      thresholds = pseudocolorThresholds[text];
      continue;
    }
    const value = parseFilterExpression(text, "pseudocolor", {});
    if (!Number.isFinite(value) || value < 0 || value > (key === "index" ? 3 : 1) ||
        key === "index" && !Number.isInteger(value)) throw new Error(`pseudocolor: invalid ${key}`);
    if (key === "index") index = value;
    else opacity = Math.fround(value);
  }
  let retainedBytes = 0;
  try {
    budget.allocateMemory(2048);
    const tables = new Int16Array(1024);
    for (let plane = 0; plane < 4; plane++) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      for (let val = 0; val < 256; val++) {
        if (thresholds) {
          const fill = thresholds.find(([end]) => val < end)!;
          tables[plane * 256 + val] = plane === 3 ? 255 : fill[plane + 1]!;
          continue;
        }
        const value = preset
          ? plane === 3 ? 255 : Number.parseInt(preset[plane]!.slice(val * 2, val * 2 + 2), 16)
          : parseFilterExpression(expressions[plane]!, "pseudocolor", { val });
        tables[plane * 256 + val] = Math.max(0, Math.min(255, Math.trunc(value)));
      }
    }
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const source = frame.native, size = frame.width * frame.height;
      const planes = source?.format === 79 ? 4 : 3;
      if (!source || ![5, 14, 79].includes(source.format) || index >= planes ||
          source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
          source.pixels.length !== size * planes || frame.data.length !== size * 4) {
        throw new Error("pseudocolor: requires native 8-bit YUV444P or YUVA444P input");
      }
      retainedBytes += source.pixels.length + frame.data.length;
      budget.allocateMemory(source.pixels.length + frame.data.length);
      const pixels = new Uint8Array(source.pixels.length);
      for (let plane = 0; plane < planes; plane++) {
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const original = source.pixels[plane * size + offset]!;
          const lookup = tables[plane * 256 + source.pixels[index * size + offset]!]!;
          pixels[plane * size + offset] = lookup < 0 ? original : original + Math.fround(opacity * (lookup - original));
        }
      }
      const native = { ...source, pixels };
      const data = scaleVideoPicture({ ...frame, native }, frame.width, frame.height)!;
      output.push({ ...frame, data, native: { ...native, rgba: data } });
    }
    retainedBytes = 0;
    return output;
  } finally {
    budget.releaseMemory(2048 + retainedBytes);
  }
}
