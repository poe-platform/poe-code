import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { transform } from "./audio-fft.js";
import { parseFilterExpressionSteps } from "./filter-expression.js";
import { compileFilterExpressionSteps } from "./filter-expression-syntax.js";

// Spectral envelope and overlap-add follow FFmpeg 7.0.2 af_adrc.c
// (LGPL-2.1-or-later), Copyright (c) 2022 Paul B Mahol.
export function* adrcSteps(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number,
  filter: string, frames: readonly { start: number; end: number; pts: number; pos?: number | undefined }[],
  budget: MediaBudgetTracker
) {
  let transfer = "p", attackMs = 50, releaseMs = 100;
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  const optionBytes = argument.length * 128 + 512;
  let scratchBytes = 0, outputBytes = 0;
  let retained = false;
  try {
    budget.allocateMemory(optionBytes);
    const options = argument ? argument.split(":") : [];
    if (options.at(-1) === "") options.pop();
    let position = 0;
    for (const option of options) {
      const equals = option.indexOf("=");
      const key = equals < 0 ? ["transfer", "attack", "release"][position++] : option.slice(0, equals).trim();
      const value = option.slice(equals + 1).trim();
      if (key === "transfer") transfer = value;
      else if (key === "attack" || key === "release") {
        const min = key === "attack" ? 1 : 5, max = key === "attack" ? 1000 : 2000;
        const number = yield* parseFilterExpressionSteps(value, "adrc", { min, max, default: key === "attack" ? 50 : 100 });
        if (!Number.isFinite(number) || number < min || number > max) throw new RangeError(`adrc: invalid ${key}`);
        if (key === "attack") attackMs = number;
        else releaseMs = number;
      } else throw new Error(`adrc: unsupported option ${key}`);
    }
    const size = sampleRate > 100000 ? 1024 : sampleRate > 50000 ? 512 : 256;
    const hop = size / 4, bins = size / 2 + 1, length = channels[0]?.length ?? 0;
    // Channels run sequentially, reusing window, FFT, overlap and envelope storage.
    outputBytes = channels.length * length * 4 + Math.ceil(length / hop) * 32;
    budget.allocateMemory(outputBytes);
    scratchBytes = size * 16 + bins * 4 + 80;
    budget.allocateMemory(scratchBytes);
    budget.checkCpu();
    const expression = yield* compileFilterExpressionSteps(transfer, "adrc");
    const output = channels.map(() => new Float32Array(length));
    const window = Float32Array.from({ length: size }, (_, i) =>
      Math.fround(0.5 * Math.fround(1 - Math.fround(Math.cos(2 * Math.PI * i / size)))));
    const real = new Float32Array(size), imaginary = new Float32Array(size);
    const overlap = new Float32Array(size), envelope = new Float32Array(bins);
    const registers = new Float64Array(10);
    const attack = Math.fround(Math.exp(-1 / (attackMs * sampleRate / 1000)));
    const release = Math.fround(Math.exp(-1 / (releaseMs * sampleRate / 1000)));
    const variables = { ch: 0, sn: 0, nb_channels: channels.length, t: 0, sr: sampleRate, p: 0, f: 0 };
    for (const [c, channel] of channels.entries()) {
      envelope.fill(0); overlap.fill(0); registers.fill(0);
      variables.ch = c;
      for (let start = 0; start < length; start += hop) {
        yield; budget.checkCpu();
        variables.sn = start; variables.t = start / sampleRate;
        imaginary.fill(0);
        for (let i = 0; i < size; i++) {
          real[i] = Math.fround(channel[start - 3 * hop + i] ?? 0) * window[i]! / size;
        }
        transform(real, imaginary);
        for (let bin = 0; bin < bins; bin++) {
          const power = Math.fround(real[bin]! * real[bin]! + imaginary[bin]! * imaginary[bin]!);
          const energy = power > 0 ? Math.fround(10 * Math.log10(power)) : -351;
          variables.p = energy; variables.f = bin * Math.fround(sampleRate * 0.5 / bins);
          const evaluated = yield* parseFilterExpressionSteps(expression, "adrc", variables, undefined, registers,
            undefined, undefined, undefined, undefined, budget);
          const target = Math.fround(Math.fround(evaluated) - energy);
          const previous = envelope[bin]!;
          const factor = target > previous ? attack : release;
          envelope[bin] = Math.fround(factor * previous) + Math.fround(Math.fround(1 - factor) * target);
          const gain = Math.fround(10 ** (envelope[bin]! / 20));
          real[bin] = real[bin]! * gain; imaginary[bin] = imaginary[bin]! * gain;
          if (bin > 0 && bin < size / 2) {
            real[size - bin] = real[bin]!; imaginary[size - bin] = -imaginary[bin]!;
          }
        }
        transform(real, imaginary, true);
        for (let i = 0; i < size; i++) overlap[i] = overlap[i]! + Math.fround(real[i]! * window[i]!);
        for (let i = 0; i < Math.min(hop, length - start); i++) output[c]![start + i] = overlap[i]! / 1.5;
        overlap.copyWithin(0, hop); overlap.fill(0, size - hop);
      }
    }
    const outputFrames: { start: number; end: number; pts: number; pos?: number | undefined }[] = [];
    for (let start = 0, index = 0; start < length; start += hop) {
      if (outputFrames.length % 1024 === 0) { yield; budget.checkCpu(); }
      while (index + 1 < frames.length && frames[index]!.end <= start) index++;
      const frame = frames[index];
      outputFrames.push({ start, end: Math.min(length, start + hop),
        pts: frame ? frame.pts + start - frame.start : start, pos: frame?.pos });
    }
    retained = true;
    return { channels: output, frames: outputFrames };
  } finally {
    budget.releaseMemory(optionBytes + scratchBytes + (retained ? 0 : outputBytes));
  }
}
