import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function hsvhold(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const keys = ["hue", "sat", "val", "similarity", "blend"];
  const values = [0, 0, 0, 0.01, 0];
  const minimum = [-360, -1, -1, 0.00001, 0];
  const maximum = [360, 1, 1, 1, 1];
  if (argument.endsWith(":")) argument = argument.slice(0, -1);
  for (const [position, part] of (argument ? argument.split(":") : []).entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position] : part.slice(0, separator).trim();
    const index = keys.indexOf(key!);
    if (index < 0) throw new Error(`hsvhold: unsupported option ${key}`);
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const value = Math.fround(parseFilterExpression(text, "hsvhold", {}));
    if (!text || !Number.isFinite(value) || value < Math.fround(minimum[index]!) || value > maximum[index]!) {
      throw new RangeError(`hsvhold: invalid ${key}`);
    }
    values[index] = value;
  }
  const [hue, saturation, value, similarity, blend] = values as [number, number, number, number, number];
  if (hue >= 0 || saturation >= 0 || value < 0 || blend !== 0) {
    throw new Error("hsvhold: requires negative hue and sat, nonnegative val, and blend=0");
  }

  const output: MediaVideoFrame[] = [];
  for (const frame of frames) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const native = frame.native;
    if (!native || native.format !== 79 || native.rgba !== frame.data ||
        native.width !== frame.width || native.height !== frame.height) {
      throw new Error("hsvhold: requires retained 8-bit YUVA444P input");
    }
    budget.allocateMemory(native.pixels.length + frame.data.length);
    const pixels = new Uint8Array(native.pixels.length);
    for (let offset = 0; offset < pixels.length; offset += 65536) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      pixels.set(native.pixels.subarray(offset, offset + 65536), offset);
    }
    const size = frame.width * frame.height;
    for (let pixel = 0; pixel < size; pixel++) {
      if (pixel % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      // Negative hue/saturation remove their distinctions. HSV distance reduces
      // to (1 + saturation²) * (Y/255 - value)², with equality outside the hold.
      const distance = pixels[pixel]! / 255 - value;
      if ((1 + saturation * saturation) * distance * distance >= similarity * similarity) {
        pixels[size + pixel] = pixels[2 * size + pixel] = 128;
      }
    }
    const filtered = { ...native, pixels };
    const data = scaleVideoPicture({ ...frame, native: filtered }, frame.width, frame.height)!;
    output.push({ ...frame, data, native: { ...filtered, rgba: data } });
  }
  return output;
}
