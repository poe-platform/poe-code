import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

const PRECISION = 1048576n;

type IdetFrame = MediaVideoFrame & {
  filterMetadata?: Record<string, string>;
  interlaced?: boolean;
  topFieldFirst?: boolean;
};

export async function* idet(
  frames: Iterable<IdetFrame> | AsyncIterable<IdetFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): AsyncGenerator<IdetFrame> {
  const defaults: Record<string, number> = {
    intl_thres: 1.04, prog_thres: 1.5, rep_thres: 3, half_life: 0, analyze_interlaced_flag: 0
  };
  let repeatThreshold = defaults.rep_thres!;
  let analyzeRemaining = 0;
  let halfLife = 0;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const equal = part.indexOf("=");
    const key = equal < 0 ? Object.keys(defaults)[index] : part.slice(0, equal).trim();
    if (!key || !Object.hasOwn(defaults, key)) throw new Error(`idet: unsupported options: ${key}`);
    const value = parseFilterExpression(equal < 0 ? part : part.slice(equal + 1), "idet", {
      default: defaults[key]!, min: key === "analyze_interlaced_flag" ? 0 : -1,
      max: key === "analyze_interlaced_flag" || key === "half_life" ? 2147483647 : 3.4028234663852886e38
    });
    if (key === "rep_thres") {
      if (!Number.isFinite(value) || value < -1 || value > 3.4028234663852886e38) {
        throw new RangeError("idet: rep_thres must be between -1 and FLT_MAX");
      }
      repeatThreshold = Math.fround(value);
    } else if (key === "half_life") {
      if (!Number.isFinite(value) || value < -1 || value > 2147483647) {
        throw new RangeError("idet: half_life must be between -1 and INT_MAX");
      }
      halfLife = Math.fround(value);
    } else if (key === "analyze_interlaced_flag") {
      if (!Number.isFinite(value) || value < 0 || value > 2147483647) {
        throw new RangeError("idet: analyze_interlaced_flag must be between 0 and INT_MAX");
      }
      analyzeRemaining = Math.round(value);
    } else if (value !== defaults[key]) throw new Error(`idet: unsupported options: ${key} must use its default`);
  }
  // Pixel buffers already belong to the input budget. Retain references only;
  // the detector owns its counters, four-frame history, and output metadata.
  const decay = halfLife > 0 ? BigInt(Math.round(Number(PRECISION) * 2 ** (-1 / halfLife))) : PRECISION;
  budget.allocateMemory(768);
  const single = [0, 0, 0, 0], multiple = [0, 0, 0, 0], repeated = [0, 0, 0];
  const weightedSingle = [0n, 0n, 0n, 0n], weightedMultiple = [0n, 0n, 0n, 0n], weightedRepeated = [0n, 0n, 0n];
  const history = [3, 3, 3, 3];
  const types = ["tff", "bff", "progressive", "undetermined"];
  const repeats = ["neither", "top", "bottom"];
  let lastType = 3;
  let analysisDone = false, flagAccuracy = 0;
  let failed = false;
  let diagnosticBytes = 0;
  const write = (text: string): Promise<void> => {
    diagnosticBytes += text.length; // Detector messages are ASCII.
    budget.checkOutputBytes(diagnosticBytes);
    return diagnostics.write(text);
  };
  let previous: { frame: IdetFrame; pixels: Uint8Array; stride: number } | undefined;
  let current: typeof previous;

  async function classify(next: NonNullable<typeof previous>): Promise<IdetFrame> {
    const { frame, pixels, stride } = current!;
    if (analyzeRemaining && !frame.interlaced) return frame;
    const { width, height } = frame;
    const alpha = [0, 0], gamma = [0, 0];
    let delta = 0, work = 0;
    for (let y = 2; y < height - 2; y++) for (let x = 0; x < width; x++) {
      if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const p = y * width + x;
      const neighbors = pixels[(p - width) * stride]! + pixels[(p + width) * stride]!;
      const value = pixels[p * stride]!;
      const before = previous!.pixels[p * previous!.stride]!;
      const after = next.pixels[p * next.stride]!;
      alpha[y & 1]! += Math.abs(neighbors - 2 * before);
      alpha[(y ^ 1) & 1]! += Math.abs(neighbors - 2 * after);
      delta += Math.abs(neighbors - 2 * value);
      gamma[(y ^ 1) & 1]! += 2 * Math.abs(value - before);
    }
    // Native threshold comparisons use float32 arithmetic.
    const type = Math.fround(alpha[0]!) > Math.fround(Math.fround(1.04) * Math.fround(alpha[1]!)) ? 0
      : Math.fround(alpha[1]!) > Math.fround(Math.fround(1.04) * Math.fround(alpha[0]!)) ? 1
      : Math.fround(alpha[1]!) > Math.fround(1.5 * Math.fround(delta)) ? 2 : 3;
    const repeat = Math.fround(gamma[0]!) > Math.fround(repeatThreshold * Math.fround(gamma[1]!)) ? 1
      : Math.fround(gamma[1]!) > Math.fround(repeatThreshold * Math.fround(gamma[0]!)) ? 2 : 0;
    history.copyWithin(1, 0);
    history[0] = type;
    let best = 3, matches = 0;
    for (const recent of history) {
      if (recent === 3) continue;
      if (best === 3) best = recent;
      if (recent !== best) { matches = 0; break; }
      matches++;
    }
    if (lastType === 3 ? matches > 0 : matches > 2) lastType = best;
    single[type]!++;
    multiple[lastType]!++;
    repeated[repeat]!++;
    budget.allocateMemory(1536 + Object.keys(frame.filterMetadata ?? {}).length * 16);
    const metadata = { ...frame.filterMetadata };
    for (const [name, value, labels, counts] of [
      ["repeated", repeat, repeats, weightedRepeated], ["single", type, types, weightedSingle],
      ["multiple", lastType, types, weightedMultiple]
    ] as const) {
      metadata[`lavfi.idet.${name}.current_frame`] = labels[value]!;
      for (const [index, label] of labels.entries()) {
        // Native av_rescale rounds each fixed-point counter before adding this frame.
        counts[index] = (counts[index]! * decay + PRECISION / 2n) / PRECISION + (index === value ? PRECISION : 0n);
        const cents = (counts[index]! * 100n + PRECISION / 2n) / PRECISION;
        metadata[`lavfi.idet.${name}.${label}`] = `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
      }
    }
    if (diagnostics.logLevel >= 48) {
      await write(`[idet] Repeated Field:${repeats[repeat]!.padStart(12)}, Single frame:${types[type]!.padStart(12)}, Multi frame:${types[lastType]!.padStart(12)}\n`);
    }
    const analyzing = analyzeRemaining > 0;
    if (analyzing) {
      if (lastType !== 3) {
        flagAccuracy += lastType === 2 ? -1 : 1;
        analyzeRemaining--;
      }
      // FFmpeg completes at one remaining, after classifying the current frame.
      analysisDone = analyzeRemaining === 1;
    }
    return { ...frame, filterMetadata: metadata,
      ...(lastType !== 3 || analyzing ? { interlaced: lastType < 2 } : {}),
      ...(lastType < 2 ? { topFieldFirst: lastType === 0 } : {}) };
  }

  try {
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      if (analysisDone || (analyzeRemaining && !current && !frame.interlaced)) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        yield analysisDone && flagAccuracy < 0 && frame.interlaced ? { ...frame, interlaced: false } : frame;
        continue;
      }
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        source.format === 8 ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("idet: requires 8-bit grayscale input");
      }
      if (current && (frame.width !== current.frame.width || frame.height !== current.frame.height)) {
        throw new Error("idet: frames must have matching dimensions");
      }
      const next = { frame, pixels: native?.pixels ?? frame.data, stride: native ? 1 : 4 };
      if (!current) { previous = current = next; continue; }
      yield await classify(next);
      if (analysisDone) {
        if (diagnostics.logLevel >= 32) await write(`[idet] Final flag accuracy ${flagAccuracy}\n`);
        previous = current = undefined;
        signal?.throwIfAborted();
        budget.checkCpu();
        yield flagAccuracy < 0 && frame.interlaced ? { ...frame, interlaced: false } : frame;
        continue;
      }
      previous = current;
      current = next;
    }
    // Native analysis duplicates the boundary frames, without emitting extras.
    if (current) {
      yield await classify(current);
      if (analysisDone && diagnostics.logLevel >= 32) await write(`[idet] Final flag accuracy ${flagAccuracy}\n`);
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    budget.releaseMemory(768);
    if (!failed && !signal?.aborted && diagnostics.logLevel >= 32) {
      const counts = (values: number[]) => values.map(value => String(value).padStart(6));
      const [neither, top, bottom] = counts(repeated);
      const [tff, bff, progressive, undetermined] = counts(single);
      const [mtff, mbff, mprogressive, mundetermined] = counts(multiple);
      await write(`[idet] Repeated Fields: Neither:${neither} Top:${top} Bottom:${bottom}\n` +
        `[idet] Single frame detection: TFF:${tff} BFF:${bff} Progressive:${progressive} Undetermined:${undetermined}\n` +
        `[idet] Multi frame detection: TFF:${mtff} BFF:${mbff} Progressive:${mprogressive} Undetermined:${mundetermined}\n`);
    }
  }
}
