import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type BlurFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* blurdetect(
  frames: Iterable<BlurFrame> | AsyncIterable<BlurFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): AsyncGenerator<BlurFrame> {
  const options = { high: 30 / 255, low: 15 / 255, radius: 50, block_pct: 80, block_width: -1, block_height: -1, planes: 1 };
  const names = Object.keys(options) as (keyof typeof options)[];
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const name = separator < 0 ? names[position++] : part.slice(0, separator).trim();
    if (!name || !Object.hasOwn(options, name)) throw new Error(`blurdetect: unsupported option ${name}`);
    const key = name as keyof typeof options;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const value = Number(text);
    const threshold = key === "high" || key === "low";
    const block = key === "block_width" || key === "block_height";
    const min = block ? -1 : threshold || key === "planes" ? 0 : 1;
    const max = block ? 2147483647 : threshold ? 1 : key === "planes" ? 15 : 100;
    if (!text || !Number.isFinite(value) || value < min || value > max || (!threshold && !Number.isInteger(value))) {
      throw new Error(`blurdetect: invalid ${name}`);
    }
    options[key] = threshold ? Math.fround(value) : value;
  }
  const low = Math.round(Math.fround(options.low) * 255);
  const high = Math.round(Math.fround(options.high) * 255);
  const kernel = [[2, 4, 5, 4, 2], [4, 9, 12, 9, 4], [5, 12, 15, 12, 5], [4, 9, 12, 9, 4], [2, 4, 5, 4, 2]];
  let blurred: Uint8Array | undefined;
  let gradients: Uint16Array | undefined;
  let directions: Uint8Array | undefined;
  let maxima: Uint8Array | undefined;
  let blocks: Float32Array | undefined;
  let blockWidth = 0, blockHeight = 0;
  let width = 0, height = 0, allocated = 0, work = 0, count = 0, total = 0;
  let failed = false;
  let diagnosticBytes = 0;
  try {
    for await (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      const native = source?.rgba === frame.data && source.width === frame.width && source.height === frame.height &&
        (source.format === 8 || source.format === 5) ? source : undefined;
      if (!native && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("blurdetect: requires 8-bit grayscale or retained YUV444P input");
      }
      if (!blurred) {
        ({ width, height } = frame);
        blockWidth = options.block_width < 1 || options.block_height < 1 ? width : options.block_width;
        blockHeight = options.block_width < 1 || options.block_height < 1 ? height : options.block_height;
        const blockCount = Math.floor(width / blockWidth) * Math.floor(height / blockHeight);
        const bytes = width * height * 5 + blockCount * 4;
        // The tracker charges before throwing on a limit, so cleanup must include this attempt.
        allocated = bytes;
        budget.allocateMemory(bytes);
        blurred = new Uint8Array(width * height);
        gradients = new Uint16Array(width * height);
        directions = new Uint8Array(width * height);
        maxima = new Uint8Array(width * height);
        blocks = new Float32Array(blockCount);
      } else if (width !== frame.width || height !== frame.height) {
        throw new Error("blurdetect: frames must have matching dimensions");
      }
      const pixels = native?.pixels ?? frame.data;
      const stride = native ? 1 : 4;
      let blur = 0, planeCount = 0;
      for (let plane = 0; plane < (native?.format === 5 ? 3 : 1); plane++) {
        if (!(options.planes & (1 << plane))) continue;
        planeCount++;
        const offset = plane * width * height;
        // Smooth one plane, retaining the two-pixel border. Frame storage is never copied.
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const p = y * width + x;
          let value = pixels[offset + p * stride]!;
          if (x >= 2 && x < width - 2 && y >= 2 && y < height - 2) {
            let sum = 0;
            for (let ky = 0; ky < 5; ky++) for (let kx = 0; kx < 5; kx++) {
              sum += kernel[ky]![kx]! * pixels[offset + ((y + ky - 2) * width + x + kx - 2) * stride]!;
            }
            value = Math.floor(sum / 159);
          }
          blurred[p] = value;
          maxima![p] = 0;
          gradients![p] = 0;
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
        for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
          if (++work % 256 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const p = y * width + x;
          const edge = maxima![p]!;
          let keep = edge > high;
          if (!keep && edge > low) {
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) keep ||= maxima![p + dy * width + dx]! > high;
          }
          // Threshold in scan order before pooling blocks; rejected neighbors become zero.
          if (!keep) maxima![p] = 0;
        }
        let blockCount = 0;
        for (let by = 0; by + blockHeight <= height; by += blockHeight) {
          for (let bx = 0; bx + blockWidth <= width; bx += blockWidth) {
            let widths = 0, edges = 0;
            for (let y = by; y < by + blockHeight; y++) for (let x = bx; x < bx + blockWidth; x++) {
              if (++work % 256 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              const p = y * width + x;
              if (!maxima![p]) continue;
              const direction = directions![p]!;
              const dx = direction === 3 ? 0 : 1;
              const dy = direction === 0 ? 0 : direction === 1 ? -1 : 1;
              const sign = blurred[p]! > blurred[p - dy * width - dx]! ? 1 : -1;
              let span = 0, boundary = false;
              // Search both ways to the nearest extremum, bounded by the configured radius.
              for (const step of [-1, 1]) {
                let distance = 0;
                for (; distance < options.radius; distance++) {
                  if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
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
            if (widths >= 2 && edges) blocks![blockCount++] = widths / edges;
          }
        }
        // In-place heapsort keeps pooling cancellable without a second block buffer.
        for (let root = Math.floor(blockCount / 2) - 1, end = blockCount - 1; end > 0;) {
          let parent: number;
          if (root >= 0) parent = root--;
          else {
            [blocks![0], blocks![end]] = [blocks![end]!, blocks![0]!];
            end--;
            parent = 0;
          }
          while (parent * 2 + 1 <= end) {
            if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            let child = parent * 2 + 1;
            if (child < end && blocks![child]! < blocks![child + 1]!) child++;
            if (blocks![parent]! >= blocks![child]!) break;
            [blocks![parent], blocks![child]] = [blocks![child]!, blocks![parent]!];
            parent = child;
          }
        }
        const selected = Math.ceil(Math.fround(blockCount * Math.fround(options.block_pct / 100)));
        let planeBlur = 0;
        for (let i = 0; i < selected; i++) {
          if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          planeBlur = Math.fround(planeBlur + blocks![i]!);
        }
        blur = Math.fround(blur + Math.fround(planeBlur / selected));
      }
      if (planeCount) blur = Math.fround(blur / planeCount);
      total += blur;
      count++;
      if (diagnostics.logLevel >= 40) {
        const report = `[blurdetect] blur: ${Number.isNaN(blur) ? "-nan" : blur.toFixed(7)}\n`;
        diagnosticBytes += report.length;
        budget.checkOutputBytes(diagnosticBytes);
        await diagnostics.write(report);
      }
      const metadataBytes = 192 + Object.keys(frame.filterMetadata ?? {}).length * 16;
      try { budget.allocateMemory(metadataBytes); }
      catch (error) { budget.releaseMemory(metadataBytes); throw error; }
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
