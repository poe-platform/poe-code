import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function pixelize(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { width: 16, height: 16, mode: 0, planes: 15 };
  const aliases = { w: "width", h: "height", m: "mode", p: "planes" } as const;
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const name = separator < 0 ? ["width", "height", "mode", "planes"][position++] : part.slice(0, separator).trim();
    const key = aliases[name as keyof typeof aliases] ?? name;
    if (key !== "width" && key !== "height" && key !== "mode" && key !== "planes") {
      throw new Error(`pixelize: unsupported option ${name}`);
    }
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const value = parseFilterExpression(text, "pixelize", { avg: 0, min: 1, max: 2 });
    const dimension = key === "width" || key === "height";
    if (!text || !Number.isInteger(value) || value < (dimension ? 1 : 0) || value > (dimension ? 1024 : key === "mode" ? 2 : 15)) {
      throw new Error(`pixelize: invalid ${key}`);
    }
    options[key] = value;
  }

  const output: MediaVideoFrame[] = [];
  let work = 0;
  for (const frame of frames) {
    signal?.throwIfAborted();
    budget.checkCpu();
    const source = frame.native;
    if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
      ![5, 14].includes(source.format)) {
      throw new Error("pixelize: requires retained 8-bit YUV444P input");
    }
    if (!(options.planes & 7)) { output.push(frame); continue; }
    budget.allocateMemory(source.pixels.length + frame.data.length);
    const pixels = new Uint8Array(source.pixels);
    const { width, height } = frame;
    for (let plane = 0; plane < 3; plane++) {
      if (!(options.planes & (1 << plane))) continue;
      const offset = plane * width * height;
      for (let top = 0; top < height; top += options.height) {
        const bottom = Math.min(top + options.height, height);
        for (let left = 0; left < width; left += options.width) {
          const right = Math.min(left + options.width, width);
          let value = options.mode === 1 ? 255 : 0;
          for (let y = top; y < bottom; y++) {
            for (let x = left; x < right; x++) {
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              const sample = pixels[offset + y * width + x]!;
              value = options.mode === 0 ? value + sample : options.mode === 1 ? Math.min(value, sample) : Math.max(value, sample);
            }
          }
          if (options.mode === 0) value = Math.trunc(value / ((right - left) * (bottom - top)));
          for (let y = top; y < bottom; y++) {
            for (let x = left; x < right; x++) {
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              pixels[offset + y * width + x] = value;
            }
          }
        }
      }
    }
    const native = { ...source, pixels };
    const data = scaleVideoPicture({ ...frame, native }, width, height)!;
    output.push({ ...frame, data, native: { ...native, rgba: data } });
  }
  return output;
}
