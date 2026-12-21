import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";

export async function ssim(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker,
  writeReport: (file: string, text: string) => Promise<void>, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let file: string | undefined;
  let shortest = false, endall = false, repeat = false;
  let pass = false, repeatLast = true;
  for (const [index, option] of (argument ? argument.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 && index === 0 ? "stats_file" : option.slice(0, separator);
    const value = separator < 0 ? option : option.slice(separator + 1);
    if (key === "stats_file" || key === "f") {
      if (!value) throw new Error("ssim: stats_file must not be empty");
      file = value;
    } else if (key === "shortest") {
      shortest = parseFilterBoolean(value, "ssim: invalid shortest");
    } else if (key === "repeatlast") {
      repeatLast = parseFilterBoolean(value, "ssim: invalid repeatlast");
    } else if (key === "eof_action") {
      if (value !== "endall" && value !== "repeat" && value !== "pass") throw new Error("ssim: unsupported eof_action");
      pass = value === "pass";
      endall = value === "endall";
      repeat = value === "repeat";
    } else throw new Error("ssim: unsupported option");
  }
  pass ||= !repeatLast;
  if (!shortest && !endall && !pass && main.length !== reference.length &&
      !(repeat && reference.length > 0 && main.length > reference.length)) {
    throw new Error("ssim: inputs must have matching frame counts");
  }
  const count = shortest || endall ? Math.min(main.length, reference.length) : main.length;
  const rows: string[] = [];
  let retainedBytes = 0, outputBytes = 0;
  try {
    retainedBytes += 24;
    budget.allocateMemory(24);
    const scores = [0, 0, 0];
    for (let index = 0; index < count; index++) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (pass && index >= reference.length) continue;
      const frame = main[index]!, other = reference[Math.min(index, reference.length - 1)]!;
      const size = frame.width * frame.height;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("ssim: inputs must have matching dimensions");
      }
      if (frame.width < 8 || frame.height < 8) throw new Error("ssim: inputs must be at least 8x8");
      // A repeated reference retains its original timestamp and decoded pixels.
      if (index < reference.length && Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("ssim: inputs must have matching timestamps and frame durations");
      }
      if ([frame, other].some(input => !input.native || input.native.format !== 5 ||
          input.native.rgba !== input.data || input.native.width !== input.width || input.native.height !== input.height ||
          input.native.pixels.length !== size * 3)) {
        throw new Error("ssim: requires native 8-bit YUV444P inputs");
      }
      // Decode owns the retained frames. Keep only two rows of 4x4 block sums:
      // sum(main), sum(reference), sum(squares), sum(products).
      const columns = Math.floor(frame.width / 4), height = Math.floor(frame.height / 4);
      const scratchBytes = columns * 4 * 4 * 2;
      retainedBytes += scratchBytes;
      budget.allocateMemory(scratchBytes);
      let previous = new Int32Array(columns * 4), current = new Int32Array(columns * 4);
      const pixels = frame.native!.pixels, target = other.native!.pixels;
      for (let plane = 0; plane < 3; plane++) {
        let total = 0;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < columns; x++) {
            if ((y * columns + x) % 256 === 0) {
              await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            }
            let a = 0, b = 0, squares = 0, products = 0;
            for (let dy = 0; dy < 4; dy++) {
              const start = plane * size + (y * 4 + dy) * frame.width + x * 4;
              for (let dx = 0; dx < 4; dx++) {
                const first = pixels[start + dx]!, second = target[start + dx]!;
                a += first; b += second;
                squares += first * first + second * second;
                products += first * second;
              }
            }
            const at = x * 4;
            current[at] = a; current[at + 1] = b;
            current[at + 2] = squares; current[at + 3] = products;
            if (y === 0 || x === 0) continue;
            const s1 = a + current[at - 4]! + previous[at]! + previous[at - 4]!;
            const s2 = b + current[at - 3]! + previous[at + 1]! + previous[at - 3]!;
            const ss = squares + current[at - 2]! + previous[at + 2]! + previous[at - 2]!;
            const s12 = products + current[at - 1]! + previous[at + 3]! + previous[at - 1]!;
            // FFmpeg rounds C1=(.01*255)^2*64 and C2=(.03*255)^2*64*63
            // to integers, then evaluates each window in single precision.
            const numerator = Math.fround(Math.fround(2 * s1 * s2 + 416) *
              Math.fround(2 * (s12 * 64 - s1 * s2) + 235963));
            const denominator = Math.fround(Math.fround(s1 * s1 + s2 * s2 + 416) *
              Math.fround(ss * 64 - s1 * s1 - s2 * s2 + 235963));
            total += Math.fround(numerator / denominator);
          }
          const swap = previous; previous = current; current = swap;
        }
        scores[plane] = total / ((columns - 1) * (height - 1));
      }
      budget.releaseMemory(scratchBytes);
      retainedBytes -= scratchBytes;
      if (file !== undefined) {
        // Reserve the ASCII row's UTF-16 storage, array entry, joined report and
        // UTF-8 output before constructing it (each row is below 150 bytes).
        retainedBytes += 1024;
        budget.allocateMemory(1024);
        const average = scores[0]! / 3 + scores[1]! / 3 + scores[2]! / 3;
        const db = Math.abs(1 - average) <= 1e-9 ? "inf" : (10 * Math.log10(1 / (1 - average))).toFixed(6);
        const row = `n:${index + 1} Y:${scores[0]!.toFixed(6)} U:${scores[1]!.toFixed(6)} V:${scores[2]!.toFixed(6)} All:${average.toFixed(6)} (${db})\n`;
        outputBytes += row.length;
        budget.checkOutputBytes(outputBytes);
        rows.push(row);
      }
    }
    signal?.throwIfAborted();
    // Input tracks own decoded pixels; reserve only the shortened array of references.
    const frameBytes = count < main.length ? count * 8 : 0;
    retainedBytes += frameBytes;
    budget.allocateMemory(frameBytes);
    const output = count < main.length ? main.slice(0, count) : main;
    if (file !== undefined) await writeReport(file, rows.join(""));
    retainedBytes -= frameBytes;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
