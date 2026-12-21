import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export function createEq(argument: string, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const keys = ["contrast", "brightness", "saturation", "gamma", "gamma_r", "gamma_g", "gamma_b", "gamma_weight", "eval"];
  let saturation = 1;
  let gamma = 1;
  let gammaWeight = 1;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[index] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (!key || !keys.includes(key)) throw new Error(`eq: unsupported option ${key ?? part}`);
    if (key === "eval") {
      if (text !== "init" && text !== "0") throw new Error("eq: only eval=init is supported");
      continue;
    }
    const value = parseFilterExpression(text, `eq ${key}`, {});
    if (!text || !Number.isFinite(value)) throw new Error(`eq: invalid ${key}`);
    if (key === "saturation") saturation = Math.max(0, Math.min(3, value));
    else if (key === "gamma") gamma = Math.max(0.1, Math.min(10, value));
    else if (key === "gamma_weight") gammaWeight = Math.max(0, Math.min(1, value));
    else if (value !== (key === "brightness" ? 0 : 1)) {
      throw new Error(`eq: only default ${key} is supported`);
    }
  }
  // FFmpeg's gamma=1 path uses a 12-bit fixed-point contrast and integer bias.
  const contrast = Math.trunc(saturation * 4096);
  const brightness = 127 - Math.trunc(contrast / 32);
  let luma: Uint8Array | undefined;
  if (gamma !== 1) {
    signal?.throwIfAborted(); budget.checkCpu();
    budget.allocateMemory(256);
    luma = new Uint8Array(256);
    for (let value = 0; value < luma.length; value++) {
      const v = value / 255;
      luma[value] = Math.min(255, Math.floor(256 * ((1 - gammaWeight) * v + gammaWeight * Math.pow(v, 1 / gamma))));
    }
  }
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const source = frame.native;
    if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
        ![0, 4, 5, 12, 13, 14].includes(source.format)) {
      throw new Error("eq: requires 8-bit planar YUV input");
    }
    if (saturation === 1 && !luma) return frame;
    budget.allocateMemory(source.pixels.byteLength + frame.data.byteLength);
    const pixels = new Uint8Array(source.pixels.length);
    const lumaSize = frame.width * frame.height;
    for (let offset = 0; offset < pixels.length; offset++) {
      if (offset % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const value = source.pixels[offset]!;
      pixels[offset] = offset < lumaSize ? (luma?.[value] ?? value) :
        saturation === 1 ? value : Math.max(0, Math.min(255, (value * contrast >> 12) + brightness));
    }
    const native = { ...source, pixels };
    const data = scaleVideoPicture({ ...frame, native }, frame.width, frame.height)!;
    return { ...frame, data, native: { ...native, rgba: data } };
  };
}
