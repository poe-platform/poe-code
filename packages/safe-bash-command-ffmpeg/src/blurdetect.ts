import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type BlurFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* blurdetect(
  frames: Iterable<BlurFrame> | AsyncIterable<BlurFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): AsyncGenerator<BlurFrame> {
  if (argument) throw new Error("blurdetect: unsupported options; supported profile uses defaults");
  // Default Canny thresholds and a single whole-frame block, as in FFmpeg 7.
  const kernel = [[2, 4, 5, 4, 2], [4, 9, 12, 9, 4], [5, 12, 15, 12, 5], [4, 9, 12, 9, 4], [2, 4, 5, 4, 2]];
  let blurred: Uint8Array | undefined;
  let gradients: Uint16Array | undefined;
  let directions: Uint8Array | undefined;
  let maxima: Uint8Array | undefined;
  let width = 0, height = 0, allocated = 0, work = 0, count = 0, total = 0;
  let failed = false;
  let diagnosticBytes = 0;
  try {
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        source.format === 8 ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("blurdetect: requires 8-bit grayscale input");
      }
      if (!blurred) {
        ({ width, height } = frame);
        const bytes = width * height * 5;
        allocated = bytes;
        budget.allocateMemory(bytes);
        blurred = new Uint8Array(width * height);
        gradients = new Uint16Array(width * height);
        directions = new Uint8Array(width * height);
        maxima = new Uint8Array(width * height);
      } else if (width !== frame.width || height !== frame.height) {
        throw new Error("blurdetect: frames must have matching dimensions");
      }
      const pixels = native?.pixels ?? frame.data;
      const stride = native ? 1 : 4;
      // Smooth one plane, retaining the two-pixel border. Frame storage is never copied.
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const p = y * width + x;
        let value = pixels[p * stride]!;
        if (x >= 2 && x < width - 2 && y >= 2 && y < height - 2) {
          let sum = 0;
          for (let ky = 0; ky < 5; ky++) for (let kx = 0; kx < 5; kx++) {
            sum += kernel[ky]![kx]! * pixels[((y + ky - 2) * width + x + kx - 2) * stride]!;
          }
          value = Math.floor(sum / 159);
        }
        blurred[p] = value;
        maxima![p] = 0;
      }
      for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const p = y * width + x;
        let gx = blurred[p - width + 1]! + 2 * blurred[p + 1]! + blurred[p + width + 1]!
          - blurred[p - width - 1]! - 2 * blurred[p - 1]! - blurred[p + width - 1]!;
        let gy = blurred[p + width - 1]! + 2 * blurred[p + width]! + blurred[p + width + 1]!
          - blurred[p - width - 1]! - 2 * blurred[p - width]! - blurred[p - width + 1]!;
        gradients![p] = Math.abs(gx) + Math.abs(gy);
        if (gx < 0) { gx = -gx; gy = -gy; }
        gy *= 65536;
        directions![p] = gy > -27146 * gx && gy < 27146 * gx ? 0
          : gy > -158218 * gx && gy < -27146 * gx ? 1
          : gy > 27146 * gx && gy < 158218 * gx ? 2 : 3;
      }
      for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const p = y * width + x;
        const delta = directions![p] === 0 ? 1 : directions![p] === 1 ? width - 1 : directions![p] === 2 ? width + 1 : width;
        const gradient = gradients![p]!;
        if (gradient > gradients![p - delta]! && gradient > gradients![p + delta]!) maxima![p] = Math.min(255, gradient);
      }
      let widths = 0, edges = 0;
      for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        if (++work % 256 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const p = y * width + x;
        const edge = maxima![p]!;
        let keep = edge > 30;
        if (!keep && edge > 15) {
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) keep ||= maxima![p + dy * width + dx]! > 30;
        }
        if (!keep) continue;
        const direction = directions![p]!;
        const dx = direction === 3 ? 0 : 1;
        const dy = direction === 0 ? 0 : direction === 1 ? -1 : 1;
        const sign = blurred[p]! > blurred[p - dy * width - dx]! ? 1 : -1;
        let span = 0, boundary = false;
        // Search both ways to the nearest extremum, bounded by the default radius.
        for (const step of [-1, 1]) {
          let distance = 0;
          for (; distance < 50; distance++) {
            const xx = x + step * (distance + 1) * dx;
            const yy = y + step * (distance + 1) * dy;
            if (xx < 0 || xx >= width || yy < 0 || yy >= height) { boundary = true; break; }
            const next = yy * width + xx;
            const delta = (blurred[next - step * (dy * width + dx)]! - blurred[next]!) * sign;
            if (step < 0 ? delta <= 0 : delta >= 0) break;
          }
          span += distance;
          if (boundary) break;
        }
        if (boundary || span === 0) continue;
        widths += direction === 1 || direction === 2 ? Math.fround(span * 0.7) : span;
        edges++;
      }
      // Native averages edge widths in double precision, then stores each block as float.
      const blur = widths >= 2 && edges ? Math.fround(widths / edges) : NaN;
      total += blur;
      count++;
      if (diagnostics.logLevel >= 40) {
        const report = `[blurdetect] blur: ${Number.isNaN(blur) ? "-nan" : blur.toFixed(7)}\n`;
        diagnosticBytes += report.length;
        budget.checkOutputBytes(diagnosticBytes);
        await diagnostics.write(report);
      }
      budget.allocateMemory(192 + Object.keys(frame.filterMetadata ?? {}).length * 16);
      yield { ...frame, filterMetadata: { ...frame.filterMetadata, "lavfi.blur": Number.isNaN(blur) ? "-nan" : blur.toFixed(6) } };
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    budget.releaseMemory(allocated);
    if (!failed && !signal?.aborted && count && diagnostics.logLevel >= 32) {
      const report = `[blurdetect] blur mean: ${Number.isNaN(total) ? "-nan" : (total / count).toFixed(7)}\n`;
      diagnosticBytes += report.length;
      budget.checkOutputBytes(diagnosticBytes);
      await diagnostics.write(report);
    }
  }
}
