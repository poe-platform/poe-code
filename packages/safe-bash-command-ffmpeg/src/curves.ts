import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

const presets: Record<string, readonly (readonly [number, number])[]> = {
  none: [],
  darker: [[0, 0], [0.5, 0.4], [1, 1]],
  increase_contrast: [[0, 0], [0.149, 0.066], [0.831, 0.905], [0.905, 0.98], [1, 1]],
  lighter: [[0, 0], [0.4, 0.5], [1, 1]],
  linear_contrast: [[0, 0], [0.305, 0.286], [0.694, 0.713], [1, 1]],
  medium_contrast: [[0, 0], [0.286, 0.219], [0.639, 0.643], [1, 1]],
  strong_contrast: [[0, 0], [0.301, 0.196], [0.592, 0.6], [0.686, 0.737], [1, 1]]
};

export async function curves(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let preset = "none";
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const [position, option] of options.entries()) {
    const equals = option.indexOf("=");
    const key = equals < 0 && position === 0 ? "preset" : option.slice(0, equals).trim();
    if (key !== "preset" || equals < 0 && position !== 0) throw new Error(`curves: unsupported option ${option}`);
    preset = (equals < 0 ? option : option.slice(equals + 1)).trim();
  }
  if (!Object.hasOwn(presets, preset)) throw new Error(`curves: unsupported preset ${preset}`);
  const points = presets[preset]!;
  await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
  if (points.length === 0) return frames;

  budget.allocateMemory(256);
  const table = new Uint8Array(256);
  try {
    // Solve the natural spline with zero endpoint second derivatives. Knot
    // coordinates stay normalized; FFmpeg truncates the sample interval starts.
    const scratchBytes = (3 * points.length - 1) * Float64Array.BYTES_PER_ELEMENT;
    budget.allocateMemory(scratchBytes);
    try {
      const widths = new Float64Array(points.length - 1);
      const upper = new Float64Array(points.length);
      const second = new Float64Array(points.length);
      for (let i = 0; i < widths.length; i++) widths[i] = points[i + 1]![0] - points[i]![0];
      for (let i = 1; i < points.length - 1; i++) {
        const left = widths[i - 1]!, right = widths[i]!;
        const rhs = 6 * ((points[i + 1]![1] - points[i]![1]) / right - (points[i]![1] - points[i - 1]![1]) / left);
        const reciprocal = 1 / (2 * (left + right) - left * upper[i - 1]!);
        upper[i] = right * reciprocal;
        second[i] = (rhs - left * second[i - 1]!) * reciprocal;
      }
      for (let i = points.length - 2; i >= 0; i--) second[i] = second[i]! - upper[i]! * second[i + 1]!;
      for (let i = 0; i < widths.length; i++) {
        const width = widths[i]!, a = points[i]![1];
        const b = (points[i + 1]![1] - a) / width - width * second[i]! / 2 - width * (second[i + 1]! - second[i]!) / 6;
        const c = second[i]! / 2, d = (second[i + 1]! - second[i]!) / (6 * width);
        const start = Math.trunc(points[i]![0] * 255), end = Math.trunc(points[i + 1]![0] * 255);
        for (let sample = start; sample <= end; sample++) {
          const x = (sample - start) / 255;
          table[sample] = Math.max(0, Math.min(255, (a + b * x + c * x * x + d * x * x * x) * 255));
        }
      }
      table[255] = 255;
    } finally { budget.releaseMemory(scratchBytes); }

    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      budget.allocateMemory(frame.data.byteLength);
      const data = new Uint8Array(frame.data.byteLength);
      for (let offset = 0; offset < data.length; offset += 4) {
        if (offset % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        data[offset] = table[frame.data[offset]!]!;
        data[offset + 1] = table[frame.data[offset + 1]!]!;
        data[offset + 2] = table[frame.data[offset + 2]!]!;
        data[offset + 3] = frame.data[offset + 3]!;
      }
      const filtered = { ...frame, data };
      delete filtered.native;
      output.push(filtered);
    }
    return output;
  } finally { budget.releaseMemory(table.byteLength); }
}
