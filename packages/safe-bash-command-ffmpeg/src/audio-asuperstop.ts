import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function superstopAudio(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number, filter: string,
  sampleFormat: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<readonly (Float32Array | Float64Array)[]> {
  const options = { centerf: 1000, order: 4, qfactor: 1, level: 1 };
  const ranges = { centerf: [2, 999999], order: [4, 20], qfactor: [0.01, 100], level: [0, 2] };
  const names = Object.keys(options) as (keyof typeof options)[];
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  for (const [index, option] of (argument ? argument.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? names[index] : option.slice(0, separator).trim() as keyof typeof options;
    if (!key || !Object.hasOwn(options, key)) throw new Error(`asuperstop: unsupported option ${key}`);
    let value = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "asuperstop", {});
    const [min, max] = ranges[key];
    if (value < min! || value > max!) throw new Error(`asuperstop: invalid ${key}`);
    if (key === "order") {
      const lower = Math.floor(value);
      value = value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
    }
    options[key] = value;
  }
  signal?.throwIfAborted();
  budget.checkCpu();
  if (options.centerf >= sampleRate / 2) return channels;

  const stages = Math.floor(options.order / 2);
  const SampleArray = sampleFormat === "dblp" ? Float64Array : Float32Array;
  const round = sampleFormat === "dblp" ? (value: number) => value : Math.fround;
  budget.allocateMemory((stages * 5 + channels.reduce((sum, channel) => sum + channel.length, 0)) * SampleArray.BYTES_PER_ELEMENT);
  const coefficients = new SampleArray(stages * 5);
  // Bilinear transform of paired Butterworth band-stop poles, in FFmpeg's
  // section order. An odd section count uses only the first pole of its pair.
  const center = 2 * Math.PI * (options.centerf / sampleRate);
  const width = 2 * Math.tan(center / (2 * options.qfactor)) / Math.sin(center);
  for (let stage = 0; stage < stages; stage += 2) {
    const damping = 2 * Math.sin((stage + 1) * Math.PI / (2 * stages));
    const a = (1 + (width / 2) ** 2) / (damping * width / 2);
    const d = Math.sqrt(width * damping / (a + Math.sqrt(a * a - 1)));
    const b = damping * (width / 2) / d;
    const w = b + Math.sqrt(b * b - 1);
    for (let j = 0; j < 2 && stage + j < stages; j++) {
      const angle = 2 * Math.atan(j ? Math.tan(center / 2) / w : w * Math.tan(center / 2));
      const beta = 0.5 * ((1 - d / 2 * Math.sin(angle)) / (1 + d / 2 * Math.sin(angle)));
      const gamma = (0.5 + beta) * Math.cos(angle);
      const alpha = 0.5 * (0.5 + beta) * ((1 - Math.cos(angle)) / (1 - Math.cos(center)));
      coefficients.set([2 * alpha, -4 * alpha * Math.cos(center), 2 * alpha, 2 * gamma, -2 * beta], (stage + j) * 5);
    }
  }
  const output: (Float32Array | Float64Array)[] = [];
  let work = 0;
  for (const channel of channels) {
    const samples = new SampleArray(channel.length);
    for (let stage = 0; stage < stages; stage++) {
      const offset = stage * 5;
      const b0 = coefficients[offset]!, b1 = coefficients[offset + 1]!, b2 = coefficients[offset + 2]!;
      const a1 = coefficients[offset + 3]!, a2 = coefficients[offset + 4]!;
      let w0 = 0, w1 = 0;
      for (let i = 0; i < samples.length; i++) {
        if (++work % 1024 === 0) {
          await yieldTurn(signal);
          signal?.throwIfAborted();
          budget.checkCpu();
        }
        const input = stage === 0 ? round(round(channel[i]!) * options.level) : samples[i]!;
        const value = round(round(input * b0) + w0);
        w0 = round(round(round(b1 * input) + w1) + round(a1 * value));
        w1 = round(round(b2 * input) + round(a2 * value));
        samples[i] = value;
      }
    }
    output.push(samples);
  }
  budget.releaseMemory(coefficients.byteLength);
  return output;
}
