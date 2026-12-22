import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Equirectangular SSIM360, including per-frame YUV444P tape measurements. */
export async function ssim360(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker,
  writeReport: (file: string, text: string) => Promise<void>, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let tape = false, nearest = false, file: string | undefined;
  for (const option of argument ? argument.split(":") : []) {
    const separator = option.indexOf("=");
    const key = option.slice(0, separator), value = option.slice(separator + 1);
    if (key === "use_tape" && (value === "0" || value === "1")) tape = value === "1";
    else if ((key === "stats_file" || key === "f") && value) file = value;
    else if (key === "ts_sync_mode") {
      if (!["default", "nearest", "0", "1"].includes(value)) throw new Error("ssim360: unsupported ts_sync_mode");
      nearest = value === "nearest" || value === "1";
    }
    else throw new Error("ssim360: options are not supported");
  }
  if (file !== undefined && !tape) throw new Error("ssim360: stats_file requires use_tape=1");
  if (!tape && main.length !== reference.length) throw new Error("ssim360: inputs must have matching frame counts");
  const rows: string[] = [];
  let retainedBytes = 0, outputBytes = 0, referenceIndex = -1;
  try {
    for (const [index, frame] of main.entries()) {
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      // SSIM360 is driven only by main timestamps, including when the reference
      // outlasts main EOF. Advance monotonically; equal distances keep the earlier frame.
      if (tape) {
        while (reference[referenceIndex + 1]) {
          const next = reference[referenceIndex + 1]!, previous = reference[referenceIndex];
          if (next.ptsSeconds > frame.ptsSeconds + 1e-9 && !(nearest && previous &&
              next.ptsSeconds - frame.ptsSeconds < frame.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
          referenceIndex++;
          if ((referenceIndex + 1) % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
        }
      }
      const other = reference[tape ? referenceIndex : index];
      if (!other) continue;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("ssim360: inputs must have matching dimensions");
      }
      if (!tape && (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9)) {
        throw new Error("ssim360: inputs must have matching timestamps and frame durations");
      }
      if (!tape) {
        if ([frame, other].some(input => !input.native || input.native.format !== 8 ||
            input.native.rgba !== input.data || input.native.width !== input.width || input.native.height !== input.height ||
            input.native.pixels.length !== input.width * input.height)) {
          throw new Error("ssim360: requires native 8-bit grayscale inputs");
        }
        const pixels = frame.native!.pixels;
        const target = other.native!.pixels;
        let nonconstant = false;
        for (let offset = 0; offset < pixels.length; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          if (pixels[offset] !== target[offset]) throw new Error("ssim360: only identical grayscale inputs are supported");
          if (pixels[offset] !== pixels[0]) nonconstant = true;
        }
        if (!nonconstant) throw new Error("ssim360: only nonconstant grayscale inputs are supported");
        continue;
      }
      const size = frame.width * frame.height;
      if ([frame, other].some(input => !input.native || input.native.format !== 5 ||
          input.native.rgba !== input.data || input.native.width !== input.width || input.native.height !== input.height ||
          input.native.pixels.length !== size * 3)) {
        throw new Error("ssim360: tape requires native 8-bit YUV444P inputs");
      }
      // Match the single-precision spherical coordinates and 16-bit bilinear weights.
      // Sample four tape rows at a time, retaining only adjacent block sums instead
      // of allocating full-resolution projection maps for both inputs and all planes.
      const f = Math.fround, pi = f(Math.PI), halfPi = f(Math.PI / 2), twoPi = f(2 * pi);
      const angle = Math.max(f(twoPi / frame.width), f(pi / frame.height));
      const conversion = f(halfPi / f(angle * angle));
      const start = f(conversion * f(Math.sin(f(-halfPi + f(4 * angle)))));
      const end = f(conversion * f(Math.sin(f(halfPi - f(3 * angle)))));
      const range = f(end - start);
      const length = Math.trunc(f(f(range + 2) / 4)) * 4;
      if (length < 8) throw new Error("ssim360: dimensions are too small for an 8-row tape");
      const scratchBytes = 131072 * 4 + 96;
      retainedBytes += scratchBytes;
      budget.allocateMemory(scratchBytes);
      const histogram = new Uint32Array(131072);
      const scores = new Float64Array(4);
      let previous = new Float64Array(4), current = new Float64Array(4);
      const pixels = frame.native!.pixels, target = other.native!.pixels;
      for (let plane = 0; plane < 3; plane++) {
        histogram.fill(0);
        previous.fill(0);
        let total = 0;
        for (let row = 0; row < length; row += 4) {
          if (row % 32 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          current.fill(0);
          for (let dy = 0; dy < 4; dy++) {
            const position = f(start + f(range * f((row + dy) / f(length - 1))));
            const middle = tapeAsin(f(position / conversion));
            let theta = f(f(middle * halfPi) / angle);
            theta = f(theta - f(twoPi * (Math.trunc(f(theta / twoPi)) - (theta < 0 ? 1 : 0))));
            theta = f(theta - f(twoPi * Math.trunc(f(theta / pi))));
            theta = Math.min(pi, Math.max(-pi, theta));
            const x = Math.min(frame.width - 1, Math.max(0, f(f(0.5 + f(theta / twoPi)) * (frame.width - 1))));
            const left = Math.trunc(x), xd = f(x - left), right = left + (xd > 1e-6 ? 1 : 0);
            const xi = f(1 - xd);
            for (let dx = 0; dx < 8; dx++) {
              const phi = f(middle + f(angle * (3 - dx)));
              const y = Math.min(frame.height - 1, Math.max(0, f(f(0.5 - f(phi / pi)) * (frame.height - 1))));
              const top = Math.trunc(y), yd = f(y - top), bottom = top + (yd > 1e-6 ? 1 : 0);
              const yi = f(1 - yd);
              const tl = Math.trunc(f(xi * yi) * 65536), tr = Math.trunc(f(xd * yi) * 65536);
              const bl = Math.trunc(f(xi * yd) * 65536), br = Math.trunc(f(xd * yd) * 65536);
              const topAt = plane * size + top * frame.width, bottomAt = plane * size + bottom * frame.width;
              const a = (tl * pixels[topAt + left]! + tr * pixels[topAt + right]! +
                bl * pixels[bottomAt + left]! + br * pixels[bottomAt + right]! + 32768) >> 16;
              const b = (tl * target[topAt + left]! + tr * target[topAt + right]! +
                bl * target[bottomAt + left]! + br * target[bottomAt + right]! + 32768) >> 16;
              current[0]! += a; current[1]! += b;
              current[2]! += a * a + b * b; current[3]! += a * b;
            }
          }
          if (row) {
            const a = current[0]! + previous[0]!, b = current[1]! + previous[1]!;
            const squares = current[2]! + previous[2]!, products = current[3]! + previous[3]!;
            const score = (2 * a * b + 416) * (2 * (products * 64 - a * b) + 235963) /
              ((a * a + b * b + 416) * (squares * 64 - a * a - b * b + 235963));
            total += score;
            histogram[Math.min(131071, Math.max(0, Math.trunc(score * 131071.5)))]!++;
          }
          const swap = previous; previous = current; current = swap;
        }
        scores[plane] = total / (length / 4 - 1);
        // FFmpeg reports mean component scores, but All is the mean of the
        // components' histogram medians (the upper middle sample for even counts).
        let count = 0, bin = 131071;
        const halfway = Math.max((length / 4 - 1) / 2, 1);
        while (bin >= 0 && count < halfway) {
          if (bin % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          count += histogram[bin--]!;
        }
        scores[3]! += (bin + 1) / 131071 / 3;
      }
      if (file !== undefined) {
        // Admit row strings, array entries, the joined report and encoded output
        // before constructing them. Each ASCII row is well below 150 bytes.
        retainedBytes += 1024;
        budget.allocateMemory(1024);
        const all = scores[3]!;
        const db = all === 1 ? "inf" : (10 * Math.log10(1 / (1 - all))).toFixed(6);
        const row = `n:${index + 1} Y:${scores[0]!.toFixed(6)} U:${scores[1]!.toFixed(6)} V:${scores[2]!.toFixed(6)} All:${all.toFixed(6)} (${db})\n`;
        outputBytes += row.length;
        budget.checkOutputBytes(outputBytes);
        rows.push(row);
      }
      budget.releaseMemory(scratchBytes);
      retainedBytes -= scratchBytes;
    }
    signal?.throwIfAborted();
    if (file !== undefined) await writeReport(file, rows.join(""));
    return main;
  } finally { budget.releaseMemory(retainedBytes); }
}

// Preserve the float polynomial and compensated half-angle reduction used by
// the reference math library; rounding a double asin changes sampled pixels.
function tapeAsin(x: number): number {
  const f = Math.fround, absolute = Math.abs(x);
  if (absolute >= 1) return f(Math.asin(x));
  const z = absolute < 0.5 ? f(x * x) : f(f(1 - absolute) * 0.5);
  let polynomial = f(f(2.417951451e-2) + f(z * f(4.216630880e-2)));
  polynomial = f(f(4.547037598e-2) + f(z * polynomial));
  polynomial = f(f(7.495297643e-2) + f(z * polynomial));
  polynomial = f(f(1.666675248e-1) + f(z * polynomial));
  const p = f(z * polynomial);
  if (absolute < 0.5) return f(x + f(x * p));
  const root = f(Math.sqrt(z)), low = f(-4.371139e-8);
  let result: number;
  if (absolute >= f(0.975)) result = f(f(Math.PI / 2) - f(f(2 * f(root + f(root * p))) - low));
  else {
    const step = 2 ** (Math.floor(Math.log2(root)) - 11);
    const high = Math.floor(root / step) * step;
    const correction = f(f(z - f(high * high)) / f(root + high));
    const residual = f(f(f(2 * root) * p) - f(low - f(2 * correction)));
    result = f(f(Math.PI / 4) - f(residual - f(f(Math.PI / 4) - f(2 * high))));
  }
  return x < 0 ? -result : result;
}
