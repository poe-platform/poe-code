import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type BlockFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* blockdetect(
  frames: Iterable<BlockFrame> | AsyncIterable<BlockFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): AsyncGenerator<BlockFrame> {
  const options = { period_min: 3, period_max: 24, planes: 1 };
  const names = ["period_min", "period_max", "planes"] as const;
  for (const [index, part] of (argument ? argument.split(":") : []).entries()) {
    const equal = part.indexOf("=");
    const name = equal < 0 ? names[index] : part.slice(0, equal);
    const text = equal < 0 ? part : part.slice(equal + 1);
    const value = text.trim() ? Number(text) : NaN;
    if (name !== "period_min" && name !== "period_max" && name !== "planes") {
      throw new Error("blockdetect: unsupported option");
    }
    const minimum = name === "planes" ? 0 : 2;
    const maximum = name === "planes" ? 15 : name === "period_min" ? 32 : 64;
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      throw new Error(`blockdetect: invalid ${name}`);
    }
    options[name] = value;
  }
  let columns: Float32Array | undefined, rows: Float32Array | undefined;
  let width = 0, height = 0, allocated = 0, count = 0, total = 0, work = 0;
  let failed = false;
  let diagnosticBytes = 0;
  try {
    for await (const frame of frames) {
      if (count % 1024 === 0) await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        (source.format === 8 || source.format === 5) ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("blockdetect: requires 8-bit grayscale or retained YUV444P input");
      }
      if (!columns) {
        ({ width, height } = frame);
        const bytes = (width + height) * Float32Array.BYTES_PER_ELEMENT;
        allocated = bytes;
        budget.allocateMemory(bytes);
        columns = new Float32Array(width);
        rows = new Float32Array(height);
      } else if (width !== frame.width || height !== frame.height) {
        throw new Error("blockdetect: frames must have matching dimensions");
      }
      const pixels = native?.pixels ?? frame.data;
      const stride = native ? 1 : 4;
      let score = 0, planeCount = 0;
      for (let plane = 0; plane < (native?.format === 5 ? 3 : 1); plane++) {
        if (!(options.planes & (1 << plane))) continue;
        planeCount++;
        let planeScore = 0;
        const offset = plane * width * height;
        // Only the accumulated first row/column is needed, not a full gradient plane.
        // Like FFmpeg, retain those totals across planes and frames and round each operation to float32.
        for (const horizontal of [true, false]) {
          const totals = horizontal ? columns : rows!;
          const length = horizontal ? width : height;
          const crossLength = horizontal ? height : width;
          const step = (horizontal ? 1 : width) * stride;
          const crossStep = (horizontal ? width : 1) * stride;
          for (let cross = 1; cross < crossLength; cross++) for (let i = 3; i < length - 4; i++) {
            if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const p = offset + cross * crossStep + i * step;
            let neighbors = 0;
            for (let distance = 1; distance <= 3; distance++) {
              neighbors += Math.abs(pixels[p + distance * step]! - pixels[p + (distance + 1) * step]!);
              neighbors += Math.abs(pixels[p - (distance - 1) * step]! - pixels[p - distance * step]!);
            }
            const gradient = Math.fround(Math.abs(pixels[p]! - pixels[p + step]!) / Math.max(1, neighbors));
            totals[i] = totals[i]! + gradient;
          }
          for (let period = options.period_min; period <= options.period_max; period++) {
            let block = 0, nonblock = 0, blocks = 0, nonblocks = 0;
            for (let i = 3; i < length - 4; i++) {
              if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              if (i % period === period - 1) {
                block = Math.fround(block + Math.max(totals[i - 1]!, totals[i]!, totals[i + 1]!));
                blocks++;
              } else {
                nonblock = Math.fround(nonblock + totals[i]!);
                nonblocks++;
              }
            }
            if (blocks && nonblocks) {
              const value = Math.fround(Math.fround(block / blocks) / Math.fround(nonblock / nonblocks));
              planeScore = planeScore > value ? planeScore : value;
            }
          }
        }
        score = Math.fround(score + planeScore);
      }
      if (planeCount) score = Math.fround(score / planeCount);
      const metadataBytes = 256 + Object.keys(frame.filterMetadata ?? {}).length * 16;
      try { budget.allocateMemory(metadataBytes); }
      catch (error) { budget.releaseMemory(metadataBytes); throw error; }
      count++;
      total += score;
      if (diagnostics.logLevel >= 40) {
        const report = `[blockdetect] block: ${Number.isNaN(score) ? "-nan" : score.toFixed(7)}\n`;
        diagnosticBytes += report.length;
        budget.checkOutputBytes(diagnosticBytes);
        await diagnostics.write(report);
      }
      yield { ...frame, filterMetadata: { ...frame.filterMetadata,
        "lavfi.block": Number.isNaN(score) ? "-nan" : score.toFixed(6)
      } };
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    budget.releaseMemory(allocated);
    if (!failed && !signal?.aborted && count && diagnostics.logLevel >= 32) {
      const mean = total / count;
      const report = `[blockdetect] block mean: ${Number.isNaN(mean) ? "-nan" : mean.toFixed(7)}\n`;
      diagnosticBytes += report.length;
      budget.checkOutputBytes(diagnosticBytes);
      await diagnostics.write(report);
    }
  }
}
