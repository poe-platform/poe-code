import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { transform } from "./audio-fft.js";
import { parseFilterExpressionSteps } from "./filter-expression.js";
import { compileFilterExpressionSteps } from "./filter-expression-syntax.js";

// Linear-phase FIR construction follows FFmpeg 7's af_firequalizer.c
// (LGPL-2.1-or-later), Copyright (c) 2015 Muhammad Faiz.
export function* firequalizerSteps(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number, filter: string,
  frames: readonly { start: number; end: number; pts: number; pos?: number | undefined }[],
  budget: MediaBudgetTracker, channelIds: readonly number[] = []
) {
  const options: Record<string, string> = {
    gain: "gain_interpolate(f)", gain_entry: "", delay: "0.01", accuracy: "5", wfunc: "hann", multi: "0"
  };
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  const optionBytes = argument.length * 64 + 512;
  let scratchBytes = 0, outputBytes = 0;
  let retained = false;
  try {
    budget.allocateMemory(optionBytes);
    let position = 0;
    for (const part of argument ? argument.split(":") : []) {
      budget.checkCpu(); yield;
      const equals = part.indexOf("=");
      const key = equals < 0 ? Object.keys(options)[position++]! : part.slice(0, equals).trim();
      if (!Object.hasOwn(options, key)) throw new Error(`firequalizer: unsupported option ${key}`);
      options[key] = (equals < 0 ? part : part.slice(equals + 1)).trim();
    }
    const multi = yield* parseFilterExpressionSteps(options.multi!, "firequalizer", { true: 1, false: 0 });
    if (multi !== 0 && multi !== 1) throw new RangeError("firequalizer: invalid multi");
    const delay = yield* parseFilterExpressionSteps(options.delay!, "firequalizer", {});
    const accuracy = yield* parseFilterExpressionSteps(options.accuracy!, "firequalizer", {});
    if (!Number.isFinite(delay) || delay < 0 || !Number.isFinite(accuracy) || accuracy < 0) {
      throw new RangeError("firequalizer: invalid delay or accuracy");
    }
    if (options.wfunc !== "hann" && options.wfunc !== "1" && options.wfunc !== "rectangular" && options.wfunc !== "0") {
      throw new Error("firequalizer: unsupported window");
    }
    const center = Math.max(1, Math.trunc(sampleRate * delay));
    const taps = 2 * center + 1;
    let size = 16;
    // Native firequalizer caps both transforms at 65536 points.
    while (size < 65536 && (size - taps + 1) * 2 < taps) size *= 2;
    if ((size - taps + 1) * 2 < taps) throw new RangeError("firequalizer: delay is too large");
    let analysisSize = size;
    while (analysisSize < 65536 && sampleRate > accuracy * analysisSize) analysisSize *= 2;
    if (sampleRate > accuracy * analysisSize) throw new RangeError("firequalizer: accuracy is too small");
    const entries: { frequency: number; gain: number }[] = [];
    for (const expression of options.gain_entry ? options.gain_entry.split(";") : []) {
      budget.checkCpu(); yield;
      if (entries.length === 4096) throw new Error("firequalizer: too many gain entries");
      const node = yield* compileFilterExpressionSteps(expression, "firequalizer");
      const atom = node.atom;
      if (typeof atom !== "object" || !("name" in atom) || atom.name !== "entry" || atom.args.length !== 2
        || node.sign !== 1 || node.powers.length || node.operations.length) throw new Error("firequalizer: invalid gain entry");
      const frequency = yield* parseFilterExpressionSteps(atom.args[0]!, "firequalizer", {});
      const gain = yield* parseFilterExpressionSteps(atom.args[1]!, "firequalizer", {});
      if (!Number.isFinite(frequency) || !Number.isFinite(gain) || (entries.length && frequency <= entries.at(-1)!.frequency)) {
        throw new Error("firequalizer: gain frequencies must be finite and strictly increasing");
      }
      entries.push({ frequency, gain });
    }
    const gainExpression = options.gain === "gain_interpolate(f)" ? undefined
      : yield* compileFilterExpressionSteps(options.gain!, "firequalizer");
    const length = channels[0]?.length ?? 0;
    const outputLength = length ? length + taps - 1 : 0;
    budget.checkDuration(outputLength / sampleRate);
    outputBytes = channels.length * outputLength * 4 + (frames.length + 1) * 32;
    budget.allocateMemory(outputBytes);
    scratchBytes = analysisSize * 8 + size * 16;
    budget.allocateMemory(scratchBytes);
    const real = new Float32Array(analysisSize), imaginary = new Float32Array(analysisSize);
    const kernelReal = new Float32Array(size), kernelImaginary = new Float32Array(size);
    const blockReal = new Float32Array(size), blockImaginary = new Float32Array(size);
    const output = channels.map(() => new Float32Array(outputLength));
    const hop = size - taps + 1;
    for (let c = 0; c < channels.length; c++) {
      // Build one curve per channel in multi mode; otherwise share channel zero's
      // kernel. Reuse the scratch planes so retained memory does not grow per curve.
      if (c === 0 || multi) {
        real.fill(0); imaginary.fill(0);
        kernelReal.fill(0); kernelImaginary.fill(0);
        let segment = 0;
        for (let bin = 0; bin <= analysisSize / 2; bin++) {
          if (bin % 1024 === 0) { budget.checkCpu(); yield; }
          const frequency = bin * sampleRate / analysisSize;
          while (segment + 1 < entries.length && frequency >= entries[segment + 1]!.frequency) segment++;
          const left = entries[segment], right = entries[segment + 1];
          const gain = gainExpression ? yield* parseFilterExpressionSteps(gainExpression, "firequalizer", { f: frequency, sr: sampleRate, ch: c, chid: channelIds[c] ?? -1, chs: channels.length })
            : !left ? 0 : !right || frequency <= left.frequency ? left.gain
            : ((frequency - left.frequency) * right.gain + (right.frequency - frequency) * left.gain) / (right.frequency - left.frequency);
          real[bin] = 10 ** (gain / 20);
          if (!Number.isFinite(real[bin])) throw new Error("firequalizer: nonfinite gain");
          if (bin > 0 && bin < analysisSize / 2) real[analysisSize - bin] = real[bin]!;
        }
        budget.checkCpu(); yield;
        transform(real, imaginary, true);
        for (let i = 0; i < taps; i++) {
          if (i % 1024 === 0) { budget.checkCpu(); yield; }
          const distance = Math.abs(i - center);
          const window = options.wfunc === "hann" || options.wfunc === "1" ? 0.5 + 0.5 * Math.cos(distance * Math.PI / center) : 1;
          kernelReal[i] = real[distance]! / analysisSize * window;
        }
        budget.checkCpu(); yield;
        transform(kernelReal, kernelImaginary);
      }
      for (let start = 0; start < length; start += hop) {
        budget.checkCpu(); yield;
        blockReal.fill(0); blockImaginary.fill(0);
        blockReal.set(channels[c]!.subarray(start, start + hop));
        transform(blockReal, blockImaginary);
        for (let i = 0; i < size; i++) {
          if (i % 1024 === 0) { budget.checkCpu(); yield; }
          const re = blockReal[i]! * kernelReal[i]! - blockImaginary[i]! * kernelImaginary[i]!;
          blockImaginary[i] = blockReal[i]! * kernelImaginary[i]! + blockImaginary[i]! * kernelReal[i]!;
          blockReal[i] = re;
        }
        transform(blockReal, blockImaginary, true);
        for (let i = 0; i < Math.min(size, outputLength - start); i++) {
          if (i % 1024 === 0) { budget.checkCpu(); yield; }
          output[c]![start + i] = output[c]![start + i]! + blockReal[i]! / size;
        }
      }
    }
    const outputFrames = [];
    for (const frame of frames) {
      if (outputFrames.length % 1024 === 0) { budget.checkCpu(); yield; }
      outputFrames.push({ ...frame });
    }
    if (length) {
      const last = frames.at(-1);
      outputFrames.push({ start: length, end: outputLength, pts: last ? last.pts + last.end - last.start : length });
    }
    retained = true;
    return { channels: output, frames: outputFrames };
  } finally {
    budget.releaseMemory(optionBytes + scratchBytes + (retained ? 0 : outputBytes));
  }
}
