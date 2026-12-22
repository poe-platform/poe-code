import type { MediaBudgetTracker, MediaCodecDescription, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { colorOptions } from "./color-options.js";
import { parseFilterExpression } from "./filter-expression.js";

export async function* setparams<T extends MediaVideoFrame & Pick<MediaCodecDescription, "colorMetadata">>(
  frames: Iterable<T> | AsyncIterable<T>, args: string, budget: MediaBudgetTracker, signal?: AbortSignal
) {
  const parameters: { colorRange?: string; colorSpace?: string; colorPrimaries?: string; colorTransfer?: string;
    interlaced?: boolean; topFieldFirst?: boolean } = {};
  const metadata: NonNullable<MediaCodecDescription["colorMetadata"]> = {};
  const keys = ["field_mode", "range", "color_primaries", "color_trc", "colorspace"];
  const parts = args ? args.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  let named = false;
  const options: Record<string, string> = {};
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[index] : part.slice(0, separator).trim();
    if (!key || !keys.includes(key) || separator < 0 && named) throw new Error(`setparams: invalid option ${part}`);
    named ||= separator >= 0;
    options[key] = separator < 0 ? part : part.slice(separator + 1);
  }
  for (const [key, expression] of Object.entries(options)) {
    const config = key === "field_mode" ? undefined : colorOptions[key === "range" ? "-color_range" : `-${key}`]!;
    const values: Record<string, number> = { ...(config?.values ?? { bff: 0, tff: 1, prog: 2 }), auto: -1 };
    const value = Object.hasOwn(values, expression) ? values[expression]!
      : parseFilterExpression(expression, "setparams", values);
    const maximum = key === "color_primaries" ? 22 : key === "color_trc" ? 18 : key === "colorspace" ? 14 : 2;
    if (!Number.isFinite(value) || value < -1 || value > maximum) throw new RangeError(`setparams: invalid ${key}`);
    const lower = Math.floor(value);
    const number = value - lower === 0.5 ? lower + (lower & 1) : Math.round(value);
    if (number === -1) continue;
    if (key === "field_mode") {
      parameters.interlaced = number !== 2;
      if (number !== 2) parameters.topFieldFirst = number === 1;
    } else if (config && config.field !== "chromaLocation") {
      metadata[config.field] = number;
      const field = key === "range" ? "colorRange" : key === "colorspace" ? "colorSpace"
        : key === "color_primaries" ? "colorPrimaries" : "colorTransfer";
      parameters[field] = Object.entries(config.values).find(([, value]) => value === number)?.[0] ?? "unknown";
    }
  }
  const changed = Object.keys(parameters).length > 0;
  const colors = Object.keys(metadata).length > 0;
  let work = 0;
  for await (const frame of frames) {
    if (++work % 1024 === 0) await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    if (!changed) { yield frame; continue; }
    // Retain only a descriptor. Native planes, pixels, timestamps and neighboring metadata stay shared.
    budget.allocateMemory(128);
    yield { ...frame, ...parameters,
      ...(colors ? { colorMetadata: { ...frame.colorMetadata, ...metadata } } : {}) };
  }
}
