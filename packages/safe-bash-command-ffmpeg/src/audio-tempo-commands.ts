import { yieldTurn } from "safe-bash-contracts/yield";
import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { parseFilterExpression } from "./filter-expression.js";
import { radix2TransformSteps } from "./audio-fft.js";

// Scheduled updates must retain both WSOLA fragments and the partially filled
// output frame: a command can arrive between loading and emitting a fragment.
export async function filterScheduledTempo(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number, sampleFormat: string,
  tempo: number, commands: readonly { sample: number; expression: string }[],
  frames: readonly { start: number; end: number; pts: number }[], budget: MediaBudgetTracker, signal?: AbortSignal, frameLimit?: number
): Promise<{ channels: readonly (Float32Array | Float64Array)[]; frames: { start: number; end: number; pts: number; inputEnd: number }[] }> {
  // Unblended samples retain the input format's precision.
  const SampleArray = sampleFormat === "dbl" || sampleFormat === "dblp" ? Float64Array : Float32Array;
  const length = channels[0]?.length ?? 0;
  const window = 2 ** Math.ceil(Math.log2(Math.max(2, Math.floor(sampleRate / 24))));
  const hop = window / 2;
  budget.allocateMemory((length + window) * 4);
  const hann = Float32Array.from({ length: window }, (_, i) => (1 - Math.cos(2 * Math.PI * i / (window - 1))) / 2);
  const mono = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    if (i % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    for (const channel of channels) {
      const sample = sampleFormat === "u8" ? channel[i]! * 128 + 128 : channel[i]!;
      // Unsigned channel magnitudes saturate at 127 when choosing the dominant channel.
      if (sampleFormat === "u8" ? Math.min(sample, 127) > Math.min(mono[i]!, 127)
        : Math.abs(sample) > Math.abs(mono[i]!)) mono[i] = sample;
    }
  }
  const output = channels.map(() => [] as number[]);
  const outputFrames: { start: number; end: number; pts: number; inputEnd: number }[] = [];
  let frameStart = 0;
  let previous = { input: 0, output: 0, count: 0 };
  let current = { input: -hop, output: -hop, count: 0 };
  // EOF alignment reloads the samples without refreshing their correlation
  // window. Retain the analyzed bounds when that fragment becomes previous.
  let previousCorrelation = { input: 0, count: 0 };
  let currentCorrelation = { input: 0, count: 0 };
  let fragments = 0;
  let consumed = 0;
  let inputEnd = 0;
  let emitted = 0;
  let destinationEnd = 0;
  let originInput = 0;
  let originOutput = 0;
  let nextCommand = 0;
  let work = 0;
  let scratch: Float64Array | undefined;
  let state: "load" | "align" | "reload" | "overlap" = "load";
  const pushFrame = () => {
    if (emitted > frameStart) {
      budget.allocateMemory(32);
      outputFrames.push({ start: frameStart, end: emitted, pts: (frames[0]?.pts ?? 0) + frameStart, inputEnd });
      frameStart = emitted;
    }
    destinationEnd = emitted;
  };
  const advance = () => {
    previous = current;
    previousCorrelation = currentCorrelation;
    current = { input: previous.input + Math.trunc(tempo * hop), output: previous.output + hop, count: 0 };
    fragments++;
    state = "load";
  };
  const load = (end: number, flushing = false) => {
    const stop = current.input + window;
    consumed = Math.max(consumed, Math.min(end, stop));
    if (!flushing && consumed < stop) return false;
    current.count = Math.max(0, Math.min(window, consumed - current.input));
    if (!flushing) currentCorrelation = { input: current.input, count: current.count };
    return true;
  };
  const align = async () => {
    currentCorrelation = { input: current.input, count: current.count };
    const drift = Math.trunc((previous.output - originOutput + hop) * tempo - (previous.input - originInput + hop));
    const start = Math.min(window, Math.max(0, -drift));
    const end = Math.max(0, Math.min(window - drift, window - window / 16));
    let correction = -drift;
    let best = -Infinity;
    let bestWeight = 0;
    let roundoff = 0;
    const first = Math.max(0, -current.input);
    // Direct work is capped; short tails need neither transforms nor scratch.
    const direct = (end - start) * Math.max(0, Math.min(current.count, previousCorrelation.count - start) - first) <= 4096;
    let correlations: Float64Array | undefined;
    if (!direct) {
      const size = window * 2;
      if (!scratch) {
        budget.allocateMemory(size * 4 * 8);
        scratch = new Float64Array(size * 4);
      }
      scratch.fill(0);
      const ar = scratch.subarray(0, size), ai = scratch.subarray(size, 2 * size);
      const br = scratch.subarray(2 * size, 3 * size), bi = scratch.subarray(3 * size);
      let previousEnergy = 0, currentEnergy = 0;
      for (let j = 0; j < window; j++) {
        ar[j] = j < previousCorrelation.count ? mono[previousCorrelation.input + j] ?? 0 : 0;
        br[j] = j >= first && j < current.count ? mono[current.input + j]! : 0;
        previousEnergy += ar[j]! * ar[j]!;
        currentEnergy += br[j]! * br[j]!;
        if (++work % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      roundoff = 8 * Number.EPSILON * Math.log2(size) * Math.sqrt(previousEnergy * currentEnergy);
      for (const [real, imaginary] of [[ar, ai], [br, bi]] as const) {
        for (const ignored of radix2TransformSteps(real, imaginary)) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        }
      }
      // Zero-padding makes inverse(FFT(previous) * conj(FFT(current)))
      // the linear correlation at each nonnegative lag, with no wraparound.
      for (let j = 0; j < size; j++) {
        const real = ar[j]! * br[j]! + ai[j]! * bi[j]!;
        ai[j] = ai[j]! * br[j]! - ar[j]! * bi[j]!;
        ar[j] = real;
        if (++work % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      for (const ignored of radix2TransformSteps(ar, ai, true)) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      }
      correlations = ar;
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    }
    for (let lag = start; lag < end; lag++) {
      let correlation = correlations ? correlations[lag]! / (window * 2) : 0;
      for (let j = first; !correlations && j < Math.min(current.count, previousCorrelation.count - lag); j++) {
        correlation += (mono[previousCorrelation.input + j + lag] ?? 0) * mono[current.input + j]!;
        if (++work % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      // Preserve the first lag on ties, including zero overlap in sparse audio;
      // otherwise FFT roundoff can turn an equal score into a different alignment.
      if (Math.abs(correlation) <= roundoff) correlation = 0;
      const weight = (drift + lag) * (lag - start) * (end - lag);
      const metric = correlation * weight;
      if (metric > best + roundoff * (Math.abs(weight) + bestWeight)) {
        best = metric; bestWeight = Math.abs(weight); correction = lag - hop;
      }
      if (++work % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    }
    if (correction) { current.input -= correction; current.count = 0; }
    return correction;
  };
  const emit = (end: number, blend: boolean) => {
    const stop = Math.min(end, destinationEnd);
    const count = Math.max(0, stop - emitted);
    budget.checkDuration(stop / sampleRate);
    budget.allocateMemory(count * channels.length * 12);
    for (let c = 0; c < channels.length; c++) {
      const channel = channels[c]!;
      const dst = output[c]!;
      for (let position = emitted; position < stop; position++) {
        const aIndex = position - previous.output;
        const bIndex = position - current.output;
        // Keep the unsigned byte origin through blending, then normalize the result.
        const a = sampleFormat === "u8" ? (channel[previous.input + aIndex] ?? -1) * 128 + 128 : channel[previous.input + aIndex] ?? 0;
        const b = sampleFormat === "u8" ? (channel[current.input + bIndex] ?? -1) * 128 + 128 : channel[current.input + bIndex] ?? 0;
        // FFmpeg 7 converts inputs and each product to float before summing and truncating PCM16.
        const sample = !blend ? b : current.input + position - emitted < 0 ? a
          : Math.fround(Math.fround(Math.fround(a) * hann[aIndex]!) + Math.fround(Math.fround(b) * hann[bIndex]!));
        dst.push(sampleFormat === "u8" ? Math.trunc(sample) / 128 - 1
          : blend && sampleFormat === "s16" ? Math.trunc(sample * 32768) / 32768 : sample);
      }
    }
    emitted = stop;
  };
  try {
    input: for (const frame of frames) {
      // The upstream filter has processed this entire frame, even while part of it is buffered.
      inputEnd = frame.end;
      while (nextCommand < commands.length && commands[nextCommand]!.sample <= frame.start) {
        const command = commands[nextCommand++]!;
        try {
          const value = parseFilterExpression(command.expression, "atempo", { min: 0.5, max: 100, default: 1 });
          if (value < 0.5 || value > 100) continue;
          tempo = value;
          originInput = previous.input + hop;
          originOutput = previous.output + hop;
        } catch { /* Native keeps the last valid tempo after a rejected command. */ }
      }
      const frameSize = Math.max(1, Math.round((frame.end - frame.start) / tempo));
      while (consumed < frame.end) {
        if (destinationEnd === emitted) destinationEnd = emitted + frameSize;
        while (true) {
          if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          if (state === "load") {
            if (!load(frame.end)) break;
            if (!fragments) { advance(); continue; }
            state = "align";
          }
          if (state === "align") state = await align() ? "reload" : "overlap";
          if (state === "reload") {
            if (!load(frame.end)) break;
            state = "overlap";
          }
          const end = Math.min(previous.output + previous.count, current.output + current.count);
          emit(end, true);
          if (emitted < end) break;
          advance();
        }
        if (destinationEnd === emitted) {
          pushFrame();
          if (outputFrames.length === frameLimit) break input;
        }
      }
    }
    // At EOF a partially loaded fragment is aligned again before the final
    // overlap. Once it reaches the input tail, copy its remaining samples.
    while (fragments && outputFrames.length !== frameLimit) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (consumed === current.input + current.count && emitted === current.output + current.count) break;
      if (destinationEnd === emitted) destinationEnd = emitted + window * 3;
      if (current.input + current.count < consumed) {
        load(consumed, true);
        if (await align()) load(consumed, true);
      }
      const overlapEnd = current.output + Math.min(hop, current.count);
      if (emitted < overlapEnd) {
        emit(Math.min(previous.output + previous.count, current.output + current.count), true);
        if (emitted < overlapEnd) { pushFrame(); continue; }
      }
      if (current.input + current.count < consumed) { advance(); pushFrame(); continue; }
      emit(current.output + current.count, false);
      pushFrame();
      if (emitted === current.output + current.count) break;
    }
    pushFrame();
    return { channels: output.map(channel => SampleArray.from(channel)), frames: outputFrames };
  } finally {
    if (scratch) budget.releaseMemory(scratch.byteLength);
  }
}
