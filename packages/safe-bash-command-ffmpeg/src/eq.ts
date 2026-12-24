import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression, parseFilterExpressionSteps } from "./filter-expression.js";
import { compileFilterExpressionSteps, type FilterExpression } from "./filter-expression-syntax.js";

export function createEq(argument: string, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const keys = ["contrast", "brightness", "saturation", "gamma", "gamma_r", "gamma_g", "gamma_b", "gamma_weight", "eval"];
  let contrast = 1;
  let brightness = 0;
  let saturation = 1;
  let gamma = 1;
  let gammaWeight = 1;
  let gammaR = 1;
  let gammaG = 1;
  let gammaB = 1;
  let gammaExpression: FilterExpression | undefined;
  let evalFrame = false;
  let n = 0;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[index] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (!key || !keys.includes(key)) throw new Error(`eq: unsupported option ${key ?? part}`);
    if (key === "eval") {
      if (!["init", "0", "frame", "1"].includes(text)) throw new Error("eq: invalid eval mode");
      evalFrame = text === "frame" || text === "1";
      continue;
    }
    if (key === "gamma") {
      const work = compileFilterExpressionSteps(text, "eq gamma");
      let step = work.next();
      while (!step.done) {
        signal?.throwIfAborted(); budget.checkCpu();
        step = work.next();
      }
      gammaExpression = step.value;
    }
    const value = parseFilterExpression(key === "gamma" ? gammaExpression! : text, `eq ${key}`, key === "gamma" ? { n: 0 } : {});
    if (!text || !Number.isFinite(value)) throw new Error(`eq: invalid ${key}`);
    if (key === "contrast") contrast = Math.max(-1000, Math.min(1000, Math.fround(value)));
    else if (key === "brightness") brightness = Math.max(-1, Math.min(1, Math.fround(value)));
    else if (key === "saturation") saturation = Math.max(0, Math.min(3, value));
    else if (key === "gamma") gamma = Math.max(0.1, Math.min(10, value));
    else if (key === "gamma_r") gammaR = Math.max(0.1, Math.min(10, value));
    else if (key === "gamma_g") gammaG = Math.max(0.1, Math.min(10, value));
    else if (key === "gamma_b") gammaB = Math.max(0.1, Math.min(10, value));
    else if (key === "gamma_weight") gammaWeight = Math.max(0, Math.min(1, value));
  }
  // FFmpeg's gamma=1 path uses a 12-bit fixed-point contrast and integer bias.
  const lumaContrast = Math.trunc(contrast * 4096);
  const lumaBrightness = Math.trunc(Math.trunc(100 * brightness + 100) * 511 / 200) - 128 - Math.trunc(lumaContrast / 32);
  const chromaContrast = Math.trunc(saturation * 4096);
  const chromaBrightness = 127 - Math.trunc(chromaContrast / 32);
  function gammaTable(planeGamma: number, planeContrast: number, planeBrightness: number, table?: Uint8Array) {
    if (planeGamma === 1 && Math.abs(planeContrast) < 7.9) return table;
    signal?.throwIfAborted(); budget.checkCpu();
    if (!table) {
      budget.allocateMemory(256);
      table = new Uint8Array(256);
    }
    for (let value = 0; value < table.length; value++) {
      const v = planeContrast * (value / 255 - 0.5) + 0.5 + planeBrightness;
      table[value] = v <= 0 ? 0 : Math.min(255,
        Math.floor(256 * ((1 - gammaWeight) * v + gammaWeight * Math.pow(v, 1 / planeGamma))));
    }
    return table;
  }
  let luma = gammaTable(gamma * gammaG, contrast, brightness);
  const cb = gammaTable(Math.sqrt(gammaB / gammaG), saturation, 0);
  const cr = gammaTable(Math.sqrt(gammaR / gammaG), saturation, 0);
  return async (frame: MediaVideoFrame): Promise<MediaVideoFrame> => {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const source = frame.native;
    if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
        ![0, 4, 5, 8, 12, 13, 14].includes(source.format)) {
      throw new Error("eq: requires 8-bit grayscale or planar YUV input");
    }
    if (evalFrame && gammaExpression) {
      const work = parseFilterExpressionSteps(gammaExpression, "eq gamma", { n });
      let step = work.next();
      while (!step.done) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        step = work.next();
      }
      if (!Number.isFinite(step.value)) throw new Error("eq: invalid gamma");
      const value = Math.max(0.1, Math.min(10, step.value));
      if (value !== gamma) { gamma = value; luma = gammaTable(gamma * gammaG, contrast, brightness, luma); }
    }
    n++;
    const lumaIdentity = contrast === 1 && brightness === 0 && gamma * gammaG === 1;
    if (lumaIdentity && (source.format === 8 || saturation === 1 && !cb && !cr)) return frame;
    budget.allocateMemory(source.pixels.byteLength + frame.data.byteLength);
    const pixels = new Uint8Array(source.pixels.length);
    const lumaSize = frame.width * frame.height;
    const crStart = lumaSize + (pixels.length - lumaSize) / 2;
    for (let offset = 0; offset < pixels.length; offset++) {
      if (offset % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const value = source.pixels[offset]!;
      if (offset < lumaSize) pixels[offset] = lumaIdentity ? value :
        gamma * gammaG === 1 && Math.abs(contrast) < 7.9 ?
          Math.max(0, Math.min(255, (value * lumaContrast >> 12) + lumaBrightness)) : luma![value]!;
      else {
        const table = offset < crStart ? cb : cr;
        pixels[offset] = table ? table[value]! : saturation === 1 ? value :
          Math.max(0, Math.min(255, (value * chromaContrast >> 12) + chromaBrightness));
      }
    }
    const native = { ...source, pixels };
    const data = scaleVideoPicture({ ...frame, native }, frame.width, frame.height)!;
    return { ...frame, data, native: { ...native, rgba: data } };
  };
}
