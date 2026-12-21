import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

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
  if (argument) throw new Error("idet: unsupported options; use default thresholds");
  // Pixel buffers already belong to the input budget. Retain references only;
  // the detector owns its counters, four-frame history, and output metadata.
  budget.allocateMemory(512);
  const single = [0, 0, 0, 0], multiple = [0, 0, 0, 0], repeated = [0, 0, 0];
  const history = [3, 3, 3, 3];
  const types = ["tff", "bff", "progressive", "undetermined"];
  const repeats = ["neither", "top", "bottom"];
  let lastType = 3;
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
    const repeat = Math.fround(gamma[0]!) > Math.fround(3 * Math.fround(gamma[1]!)) ? 1
      : Math.fround(gamma[1]!) > Math.fround(3 * Math.fround(gamma[0]!)) ? 2 : 0;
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
      ["repeated", repeat, repeats, repeated], ["single", type, types, single],
      ["multiple", lastType, types, multiple]
    ] as const) {
      metadata[`lavfi.idet.${name}.current_frame`] = labels[value]!;
      for (const [index, label] of labels.entries()) metadata[`lavfi.idet.${name}.${label}`] = counts[index]!.toFixed(2);
    }
    if (diagnostics.logLevel >= 48) {
      await write(`[idet] Repeated Field:${repeats[repeat]!.padStart(12)}, Single frame:${types[type]!.padStart(12)}, Multi frame:${types[lastType]!.padStart(12)}\n`);
    }
    return { ...frame, filterMetadata: metadata,
      ...(lastType === 3 ? {} : { interlaced: lastType !== 2 }),
      ...(lastType < 2 ? { topFieldFirst: lastType === 0 } : {}) };
  }

  try {
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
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
      previous = current;
      current = next;
    }
    // Native analysis duplicates the boundary frames, without emitting extras.
    if (current) yield await classify(current);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    budget.releaseMemory(512);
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
