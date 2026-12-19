import { resampleMultiplyAdd } from "./audio-resample-fma.js";
import { besselI0 } from "./audio-resample-bessel.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { MediaBudgetTracker } from "@poe-code/mp4-ast";

export async function resampleAudio(
  channels: readonly (Float32Array | Float64Array)[], outputLength: number, inputRate: number, outputRate: number,
  budget: MediaBudgetTracker, signal?: AbortSignal, filterType: "cubic" | "kaiser" | "blackman_nuttall" = "kaiser", kaiserBeta = 9, filterSize = 32, resampleCutoff = 0, phaseShift = 10, linearInterp = 1, exactRational = 1,
  frameLimit?: {
    count?: number; ends: readonly number[]; outputEnds?: number[];
    timestamps?: readonly { start: number; pts: number }[] | undefined; outputPts?: number[];
  },
  internalFormat: "fltp" | "dblp" = "fltp"
): Promise<(Float32Array | Float64Array)[]> {
  const rateRatio = inputRate / outputRate;
  const length = channels[0]?.length ?? 0;
  // Zero selects swresample’s default cutoff; scale support with the effective ratio.
  const cutoff = Math.min((resampleCutoff || 0.97) / rateRatio, 1);
  // Startup needs filterLength + 1 input samples, including the limited
  // reflected tail added on flush. Short clips may never initialize at all.
  const filterLength = filterSize <= cutoff ? 1
    : 2 * Math.ceil(filterSize / 2 / cutoff);
  const center = Math.floor((filterLength - 1) / 2);
  if (length <= filterLength) {
    const flushedLength = length + Math.ceil(length / 2);
    outputLength = flushedLength <= filterLength ? 0
      : Math.ceil((flushedLength - filterLength / 2) / rateRatio);
  } else {
    // Flush reflects half the remaining input buffer, capped at the filter size.
    // A rounded-up duration can need more support than that tail provides.
    const rightSupport = filterLength - center - 1;
    const emitted = Math.ceil((length - rightSupport) * outputRate / inputRate);
    const remaining = Math.max(0, length - Math.floor(emitted * inputRate / outputRate) + center);
    const reflection = Math.ceil(Math.min(remaining, filterLength) / 2);
    outputLength = Math.min(outputLength,
      Math.ceil((length + reflection - rightSupport) * outputRate / inputRate));
  }
  if (frameLimit) {
    let frames = 0;
    let emitted = 0;
    let nextPts = 0;
    if (frameLimit.count === 0) outputLength = 0;
    for (const [index, end] of frameLimit.ends.entries()) {
      const timestamp = frameLimit.timestamps?.[index];
      // swr_next_pts subtracts buffered input from every incoming timestamp,
      // even when startup cannot emit a frame yet. Flush retains that clock.
      if (timestamp && !Number.isNaN(timestamp.pts)) {
        nextPts = (timestamp.pts - timestamp.start) / rateRatio + emitted;
      }
      const available = Math.min(length, end);
      if (available <= filterLength) continue;
      // Each input frame emits only samples whose filter support is available.
      // The remaining tail is a separate frame emitted during flush.
      const produced = Math.max(0, Math.ceil((available - (filterLength - center - 1)) / rateRatio));
      if (produced <= emitted) continue;
      const previous = emitted;
      emitted = Math.min(outputLength, produced);
      frameLimit.outputEnds?.push(emitted);
      frameLimit.outputPts?.push(timestamp && Number.isNaN(timestamp.pts)
        ? NaN : Math.sign(nextPts) * Math.round(Math.abs(nextPts)));
      nextPts += emitted - previous;
      if (++frames === frameLimit.count) {
        outputLength = Math.min(outputLength, emitted);
        break;
      }
    }
    if (emitted < outputLength) {
      frameLimit.outputEnds?.push(outputLength);
      frameLimit.outputPts?.push(Math.sign(nextPts) * Math.round(Math.abs(nextPts)));
    }
  }
  const SampleArray = internalFormat === "dblp" ? Float64Array : Float32Array;
  const laneCount = internalFormat === "dblp" ? 4 : 8;
  const outputBytes = channels.length * outputLength * SampleArray.BYTES_PER_ELEMENT;
  const scratchBytes = length === 0 || outputLength === 0 ? 0
    : channels.length * (2 + laneCount) * SampleArray.BYTES_PER_ELEMENT;
  // Own all resampling storage here, after the actual output length is known.
  try {
    budget.allocateMemory(outputBytes + scratchBytes);
    const output = channels.map(() => new SampleArray(outputLength));
    if (length === 0 || outputLength === 0) return output;
    // Startup reflects around the first sample; flushing repeats the last sample.
    const period = Math.max(1, 2 * length - 1);
    const sums = new SampleArray(channels.length * 2);
    const lanes = new SampleArray(channels.length * laneCount);
    let phaseCount = 2 ** phaseShift;
    if (exactRational) {
      let divisor = inputRate;
      let remainder = outputRate;
      while (remainder) [divisor, remainder] = [remainder, divisor % remainder];
      const exactPhases = outputRate / divisor;
      if (exactPhases <= phaseCount) phaseCount = exactPhases;
    }
    function filterWeight(distance: number): number {
      if (filterType === "cubic") {
        const x = Math.abs(distance * cutoff);
        // SWR evaluates this cubic over the full filter support, including x > 2.
        return x < 1
          ? 1 - 3 * x * x + 2 * x * x * x - 0.5 * (-x * x + x * x * x)
          : -0.5 * (-4 + 8 * x - 5 * x * x + x * x * x);
      }
      const phase = Math.PI * distance * cutoff;
      const w = 2 * phase / (cutoff * filterLength * Math.PI);
      let window: number;
      if (filterType === "blackman_nuttall") {
        const angle = Math.PI * w;
        window = 0.3635819 + 0.4891775 * Math.cos(angle)
          + 0.1365995 * Math.cos(2 * angle) + 0.0106411 * Math.cos(3 * angle);
      } else {
        window = besselI0(kaiserBeta * Math.sqrt(Math.max(1 - w * w, 0)));
      }
      // At unit cutoff SWR alternates a shared phase sine, making integer
      // phase taps exactly zero away from the center.
      const offset = Math.ceil(distance) - distance;
      const sine = cutoff === 1
        ? Math.sin(Math.PI * offset) * (Math.abs(Math.ceil(distance)) % 2 === 0 ? -1 : 1)
        : Math.sin(phase);
      return (phase === 0 ? 1 : sine / phase) * window;
    }
    let work = 0;
    // All phases use the integer-phase coefficient sum for normalization.
    let normalization = 0;
    for (let j = -center; j < filterLength - center; j++) {
      normalization += filterWeight(j);
      if (++work % 16384 === 0) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
      }
    }
    // FFmpeg's x86 paths accumulate eight float or four double lanes, then sum halves.
    // Keep adjacent-phase interpolation on its separate scalar path.
    const interpolate = linearInterp !== 0 && inputRate * phaseCount % outputRate !== 0;
    for (let i = 0; i < outputLength; i++) {
      sums.fill(0);
      lanes.fill(0);
      const phasePosition = i * (inputRate * phaseCount) / outputRate;
      const fraction = linearInterp ? phasePosition - Math.floor(phasePosition) : 0;
      // Default linear interpolation blends adjacent polyphase filter responses.
      // Evaluate only those phases, without allocating a potentially huge bank.
      for (let side = 0; side < (fraction === 0 ? 1 : 2); side++) {
        const samplePosition = (Math.floor(phasePosition) + side) / phaseCount;
        for (let j = Math.floor(samplePosition) - center; j < Math.floor(samplePosition) - center + filterLength; j++) {
          const distance = j - samplePosition;
          const weight = filterWeight(distance);
          // Reflect at both ends, including clips shorter than the filter support.
          const wrapped = ((j % period) + period) % period;
          const index = wrapped < length ? wrapped : period - wrapped;
          const coefficient = internalFormat === "dblp" ? weight / normalization : Math.fround(weight / normalization);
          const lane = (j - Math.floor(samplePosition) + center) % laneCount;
          for (let c = 0; c < channels.length; c++) {
            if (interpolate) {
              const sum = c * 2 + side;
              const product = channels[c]![index]! * coefficient;
              sums[sum] = sums[sum]! + (internalFormat === "dblp" ? product : Math.fround(product));
            } else lanes[c * laneCount + lane] = internalFormat === "dblp"
              ? resampleMultiplyAdd(channels[c]![index]!, coefficient, lanes[c * laneCount + lane]!)
              : lanes[c * laneCount + lane]! + channels[c]![index]! * coefficient;
          }
          if (++work % 16384 === 0) {
            await yieldTurn(signal);
            signal?.throwIfAborted();
            budget.checkCpu();
          }
        }
      }
      for (let c = 0; c < channels.length; c++) {
        if (interpolate) {
          // SWR rounds each phase response before interpolating their difference.
          const first = sums[c * 2]!;
          const difference = sums[c * 2 + 1]! - first;
          output[c]![i] = first + (internalFormat === "dblp" ? difference : Math.fround(difference)) * fraction;
        } else {
          const base = c * laneCount;
          for (let step = laneCount / 2; step >= 1; step /= 2) {
            for (let lane = 0; lane < step; lane++) {
              lanes[base + lane] = lanes[base + lane]! + lanes[base + lane + step]!;
            }
          }
          output[c]![i] = lanes[base]!;
        }
      }
    }
    signal?.throwIfAborted();
    budget.checkCpu();
    return output;
  } catch (error) {
    budget.releaseMemory(outputBytes);
    throw error;
  } finally {
    budget.releaseMemory(scratchBytes);
  }
}

export async function convertAudioSampleFormat(
  channels: readonly (Float32Array | Float64Array)[], source: string, format: string,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<readonly (Float32Array | Float64Array)[]> {
  const truncate = ["u8", "u8p", "s16", "s16p", "s32", "s32p", "s64", "s64p"].includes(source);
  if (format === "dbl" || format === "dblp") return channels;
  const floating = format === "flt" || format === "fltp";
  const scale = format === "u8" || format === "u8p" ? 128 : format === "s32" || format === "s32p" ? 2147483648
    : format === "s64" || format === "s64p" ? 2 ** 63 : 32768;
  const ChannelArray = floating ? Float32Array : Float64Array;
  budget.allocateMemory((channels[0]?.length ?? 0) * channels.length * ChannelArray.BYTES_PER_ELEMENT);
  const output = channels.map(channel => new ChannelArray(channel.length));
  for (let i = 0; i < channels[0]!.length; i++) {
    if (i % 4096 === 0) {
      await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
    }
    for (let c = 0; c < channels.length; c++) {
      if (floating) {
        output[c]![i] = channels[c]![i]!;
        continue;
      }
      const sample = channels[c]![i]! * scale;
      // Integer PCM narrows by discarding low bits; floating PCM rounds to nearest even.
      const lower = Math.floor(sample);
      const quantized = truncate ? lower : sample - lower === 0.5
        ? lower + Math.abs(lower % 2) : Math.round(sample);
      // Integer PCM has no signed zero, even when floating-point rounding produces -0.
      output[c]![i] = quantized === 0 ? 0 : Math.max(-scale, Math.min(scale - 1, quantized)) / scale;
    }
  }
  return output;
}
