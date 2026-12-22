import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";
import { parseFilterFloat } from "./filter-float.js";

export class CompandError extends Error {
  constructor(message: string, readonly stage: "options" | "configuration", readonly exitCode = 234) {
    super(message);
  }
}

export async function compandAudio(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number, filter: string, budget: MediaBudgetTracker, signal?: AbortSignal,
  warn?: (message: string) => Promise<void>, initialVolume?: number, bandDelay = 0
): Promise<{ channels: Float64Array[]; delay: number }> {
  const defaults: Record<string, string> = {
    attacks: "0", decays: "0.8", points: "-70/-70|-60/-20|1/0", "soft-knee": "0.01", gain: "0", volume: "0", delay: "0"
  };
  const options = { ...defaults };
  const names = Object.keys(options);
  const number = (value: string, min = -Infinity, max = Infinity, parse: (value: string) => number = Number): number => {
    const parsed = parse(value);
    if (!value.trim() || !Number.isFinite(parsed)) throw new Error(`compand: invalid value ${value}`);
    if (parsed < min || parsed > max) throw new CompandError(`compand: invalid value ${value}`, "configuration");
    return parsed;
  };
  const ranges: Record<string, readonly [number, number]> = {
    "soft-knee": [0.01, 900], gain: [-900, 900], volume: [-900, 0], delay: [0, 20]
  };
  const numericOption = (key: string): number => {
    const [min, max] = ranges[key]!;
    let parsed: number;
    try {
      parsed = parseFilterExpression(options[key]!, "compand", { min, max, default: Number(defaults[key]) }, undefined, new Float64Array(10));
    } catch (error) {
      throw new CompandError((error as Error).message, "options");
    }
    if (parsed < min || parsed > max) throw new CompandError(`compand: invalid ${key}`, "options", 222);
    return parsed;
  };
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  const parts = argument.split(":");
  if (parts.at(-1) === "") parts.pop();
  let positional = 0;
  for (const option of parts) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? names[positional] : option.slice(0, separator).trim();
    // FFmpeg restarts shorthand after a named option, skipping the preceding
    // option's offset when it was already the first (attacks) slot.
    positional = separator < 0 ? positional + 1 : positional === 0 ? 1 : 0;
    if (key === "enable") throw new CompandError("compand: timeline is unsupported", "options", 176);
    const value = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "threads" || key === "thread_type" || key === "extra_hw_frames") {
      try {
        validateWeaveGenericOption(key, value, "compand");
      } catch (error) {
        throw new CompandError((error as Error).message, "options", error instanceof RangeError ? 222 : 234);
      }
      continue;
    }
    if (!key || !Object.hasOwn(options, key)) throw new CompandError(`compand: unsupported option ${key}`, "options", 8);
    options[key] = value;
    if (Object.hasOwn(ranges, key)) numericOption(key);
  }
  const knee = numericOption("soft-knee");
  const gain = numericOption("gain");
  const initial = 10 ** ((initialVolume ?? numericOption("volume")) / 20);
  const delay = bandDelay || Math.floor(numericOption("delay") * sampleRate);
  const items = (value: string) => value.split("|").flatMap(part => part.split(" ")).filter(Boolean);
  const attackItems = items(options.attacks!);
  const decayItems = items(options.decays!);
  if (attackItems.length > channels.length || decayItems.length > channels.length) {
    await warn?.("Number of attacks/decays bigger than number of channels. Ignoring rest of entries.\n");
  }
  const attacks = attackItems.slice(0, channels.length).map(value => number(value, 0, Infinity, parseFilterFloat));
  const decays = decayItems.slice(0, channels.length).map(value => number(value, 0, Infinity, parseFilterFloat));
  if (!attacks.length || !decays.length || attacks.length !== decays.length) {
    throw new CompandError("compand: attacks and decays must have matching channel counts", "configuration");
  }
  const points = options.points!.split("|").flatMap(part => part.split(" ")).map(value => {
    const pair = value.split("/", 2);
    if (pair.length !== 2 || !pair[1]) throw new CompandError("compand: expected input/output points", "configuration");
    const x = number(pair[0]!);
    return { x, y: number(pair[1]!, -Infinity, Infinity, Number.parseFloat) - x };
  });
  for (let i = 1; i < points.length; i++) {
    if (points[i]!.x < points[i - 1]!.x) throw new CompandError("compand: points must be increasing", "configuration");
  }
  if (points.at(-1)!.x < 0) points.push({ x: 0, y: 0 });
  points.unshift({ x: points[0]!.x - 2 * knee, y: points[0]!.y });
  const pointCount = points.length;
  for (let i = 2; i < points.length; i++) {
    const [a, b, c] = [points[i - 2]!, points[i - 1]!, points[i]!];
    if ((b.y - a.y) * (c.x - b.x) === (c.y - b.y) * (b.x - a.x)) {
      points.splice(i - 1, 1);
      i--;
    }
  }
  // Work in dB gain space. Round each corner with a quadratic through
  // the incoming edge, the three-point centroid, and the outgoing edge.
  const segments: { x: number; y: number; a: number; b: number }[] = [];
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1]!;
    const center = points[i]!;
    const slope = (center.y - previous.y) / (center.x - previous.x);
    segments.push({ ...previous, a: 0, b: slope });
    // mcompand retains the old final point after compacting collinear points.
    // Otherwise the last corner rounds toward an implicit zero-gain point.
    const next = points[i + 1] ?? (initialVolume !== undefined && points.length < pointCount ? center : { x: 0, y: 0 });
    const incoming = Math.min(knee, Math.hypot(center.x - previous.x, center.y - previous.y));
    const outgoing = Math.min(knee, Math.hypot(next.x - center.x, next.y - center.y) / 2);
    const before = Math.atan2(center.y - previous.y, center.x - previous.x);
    const after = Math.atan2(next.y - center.y, next.x - center.x);
    const x = center.x - incoming * Math.cos(before);
    const y = center.y - incoming * Math.sin(before);
    const endX = center.x + outgoing * Math.cos(after);
    const endY = center.y + outgoing * Math.sin(after);
    const midX = (x + center.x + endX) / 3 - x;
    const midY = (y + center.y + endY) / 3 - y;
    const dx = endX - x;
    const dy = endY - y;
    const a = (dy / dx - midY / midX) / (dx - midX);
    segments.push({ x, y, a, b: midY / midX - a * midX });
    center.x = endX;
    center.y = endY;
  }
  segments.push({ ...points.at(-1)!, a: 0, b: 0 });
  // mcompand's transfer table ends with a unity-gain segment above 0 dB.
  if (initialVolume !== undefined) segments.push({ x: 0, y: 0, a: 0, b: 0 });
  const length = channels[0]?.length ?? 0;
  budget.allocateMemory(length * channels.length * 8);
  const output = channels.map(() => new Float64Array(length));
  const coefficient = (seconds: number) => seconds <= 1 / sampleRate ? 1 : -Math.expm1(-1 / (sampleRate * seconds));
  for (let c = 0; c < channels.length; c++) {
    const attack = coefficient(attacks[Math.min(c, attacks.length - 1)]!);
    const decay = coefficient(decays[Math.min(c, decays.length - 1)]!);
    let envelope = initial;
    let multiplier = 1;
    for (let i = 0; i < length; i++) {
      if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const sample = channels[c]![i]!;
      const delta = Math.abs(sample) - envelope;
      envelope += delta * (delta > 0 ? attack : decay);
      const db = Math.max(segments[0]!.x, 20 * Math.log10(envelope));
      // The final knee can turn back toward 0 dB: use the first boundary,
      // as FFmpeg does, rather than assuming the segments remain sorted.
      let index = 0;
      while (index + 1 < segments.length && segments[index + 1]!.x < db) index++;
      const segment = segments[index]!;
      const offset = db - segment.x;
      multiplier = 10 ** ((gain + segment.y + offset * (segment.a * offset + segment.b)) / 20);
      if (i >= delay) output[c]![i - delay + bandDelay] = channels[c]![i - delay]! * multiplier;
    }
    // mcompand emits the delayed sample with the current envelope and drops the tail.
    if (bandDelay > 0) continue;
    // Drain with the final envelope. If the delay buffer never filled, FFmpeg
    // starts in its unused silent tail and still emits only `length` samples.
    const silence = Math.max(0, delay - length);
    for (let i = Math.max(silence, length - delay); i < length; i++) {
      if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      output[c]![i] = channels[c]![i - silence]! * multiplier;
    }
  }
  return { channels: output, delay };
}
