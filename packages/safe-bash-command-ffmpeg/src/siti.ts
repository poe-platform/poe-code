import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type SitiFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* siti(
  frames: Iterable<SitiFrame> | AsyncIterable<SitiFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): AsyncGenerator<SitiFrame> {
  const option = argument.startsWith("print_summary=") ? argument.slice(14) : argument;
  if (!["", "0", "1", "false", "true", "no", "yes", "off", "on"].includes(option)) {
    throw new Error("siti: invalid print_summary option");
  }
  const summary = ["1", "true", "yes", "on"].includes(option);
  let previous: Uint8Array | undefined;
  let metrics: Float32Array | undefined;
  let width = 0, height = 0, allocated = 0, count = 0;
  let sumSi = 0, sumTi = 0, minSi = Infinity, minTi = Infinity, maxSi = 0, maxTi = 0;
  let failed = false;

  // Native SITI stores metrics, deviations, products, and totals as float32.
  async function deviation(length: number): Promise<number> {
    let mean = 0;
    for (let i = 0; i < length; i++) {
      if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      mean += metrics![i]!;
    }
    mean /= length;
    let squares = 0;
    for (let i = 0; i < length; i++) {
      if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const delta = Math.fround(metrics![i]! - mean);
      squares += Math.fround(delta * delta);
    }
    return Math.fround(Math.sqrt(squares / length));
  }

  try {
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        source.format === 8 ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("siti: requires 8-bit grayscale input");
      }
      if (!previous) {
        ({ width, height } = frame);
        if (width < 3 || height < 3) throw new Error("siti: frames must be at least 3x3");
        const bytes = width * height * (1 + Float32Array.BYTES_PER_ELEMENT);
        budget.allocateMemory(bytes);
        allocated = bytes;
        previous = new Uint8Array(width * height);
        metrics = new Float32Array(width * height);
      } else if (width !== frame.width || height !== frame.height) {
        throw new Error("siti: frames must have matching dimensions");
      }
      // Gray negotiates full-range YUV in native FFmpeg; its luma is unchanged.
      const pixels = native?.pixels ?? frame.data;
      const stride = native ? 1 : 4;
      let position = 0;
      for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        if (position % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const p = y * width + x;
        const topLeft = pixels[(p - width - 1) * stride]!;
        const topRight = pixels[(p - width + 1) * stride]!;
        const bottomLeft = pixels[(p + width - 1) * stride]!;
        const bottomRight = pixels[(p + width + 1) * stride]!;
        const gx = topLeft - topRight + 2 * (pixels[(p - 1) * stride]! - pixels[(p + 1) * stride]!) + bottomLeft - bottomRight;
        const gy = topLeft + topRight + 2 * (pixels[(p - width) * stride]! - pixels[(p + width) * stride]!) - bottomLeft - bottomRight;
        metrics![position++] = Math.sqrt(gx * gx + gy * gy);
      }
      const si = await deviation(position);
      for (let p = 0; p < previous.length; p++) {
        if (p % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const value = pixels[p * stride]!;
        metrics![p] = count ? value - previous[p]! : 0;
        previous[p] = value;
      }
      const ti = await deviation(previous.length);
      count++;
      sumSi = Math.fround(sumSi + si); sumTi = Math.fround(sumTi + ti);
      minSi = Math.min(minSi, si); minTi = Math.min(minTi, ti);
      maxSi = Math.max(maxSi, si); maxTi = Math.max(maxTi, ti);
      budget.allocateMemory(256 + Object.keys(frame.filterMetadata ?? {}).length * 16);
      yield { ...frame, filterMetadata: { ...frame.filterMetadata,
        "lavfi.siti.si": si.toFixed(2), "lavfi.siti.ti": ti.toFixed(2)
      } };
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    budget.releaseMemory(allocated);
    if (!failed && !signal?.aborted && summary && count && diagnostics.logLevel >= 32) {
      const report = `[siti] SITI Summary:\nTotal frames: ${count}\n\n` +
        `Spatial Information:\nAverage: ${Math.fround(sumSi / count).toFixed(6)}\nMax: ${maxSi.toFixed(6)}\nMin: ${minSi.toFixed(6)}\n\n` +
        `Temporal Information:\nAverage: ${Math.fround(sumTi / count).toFixed(6)}\nMax: ${maxTi.toFixed(6)}\nMin: ${minTi.toFixed(6)}\n`;
      budget.checkOutputBytes(report.length);
      await diagnostics.write(report);
    }
  }
}
