import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

// Declaration order is FFmpeg's numeric preset order (0 through 10).
const presets: Record<string, [number, number][][]> = {
  none: [],
  color_negative: [
    [[0.129, 1], [0.466, 0.498], [0.725, 0]],
    [[0.109, 1], [0.301, 0.498], [0.517, 0]],
    [[0.098, 1], [0.235, 0.498], [0.423, 0]]
  ],
  cross_process: [
    [[0, 0], [0.25, 0.156], [0.501, 0.501], [0.686, 0.745], [1, 1]],
    [[0, 0], [0.25, 0.188], [0.38, 0.501], [0.745, 0.815], [1, 0.815]],
    [[0, 0], [0.231, 0.094], [0.709, 0.874], [1, 1]]
  ],
  darker: [[[0, 0], [0.5, 0.4], [1, 1]]],
  increase_contrast: [[[0, 0], [0.149, 0.066], [0.831, 0.905], [0.905, 0.98], [1, 1]]],
  lighter: [[[0, 0], [0.4, 0.5], [1, 1]]],
  linear_contrast: [[[0, 0], [0.305, 0.286], [0.694, 0.713], [1, 1]]],
  medium_contrast: [[[0, 0], [0.286, 0.219], [0.639, 0.643], [1, 1]]],
  negative: [[[0, 1], [1, 0]]],
  strong_contrast: [[[0, 0], [0.301, 0.196], [0.592, 0.6], [0.686, 0.737], [1, 1]]],
  vintage: [
    [[0, 0.11], [0.42, 0.51], [1, 0.95]],
    [[0, 0], [0.5, 0.48], [1, 1]],
    [[0, 0.22], [0.49, 0.44], [1, 0.8]]
  ]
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
  if (preset && Number.isInteger(Number(preset))) preset = Object.keys(presets)[Number(preset)] ?? preset;
  if (!Object.hasOwn(presets, preset)) throw new Error(`curves: unsupported preset ${preset}`);
  const channels = presets[preset]!;
  await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
  if (channels.length === 0) return frames;

  budget.allocateMemory(256 * channels.length);
  const tables = new Uint8Array(256 * channels.length);
  try {
    for (const [channel, points] of channels.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const table = tables.subarray(channel * 256, (channel + 1) * 256);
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
        table.fill(Math.trunc(points[0]![1] * 255), 0, Math.trunc(points[0]![0] * 255));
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
        table.fill(Math.trunc(points.at(-1)![1] * 255), Math.trunc(points.at(-1)![0] * 255));
      } finally { budget.releaseMemory(scratchBytes); }
    }
    const green = channels.length === 1 ? 0 : 256;
    const blue = channels.length === 1 ? 0 : 512;

    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      budget.allocateMemory(frame.data.byteLength);
      const data = new Uint8Array(frame.data.byteLength);
      for (let offset = 0; offset < data.length; offset += 4) {
        if (offset % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        data[offset] = tables[frame.data[offset]!]!;
        data[offset + 1] = tables[green + frame.data[offset + 1]!]!;
        data[offset + 2] = tables[blue + frame.data[offset + 2]!]!;
        data[offset + 3] = frame.data[offset + 3]!;
      }
      const filtered = { ...frame, data };
      delete filtered.native;
      output.push(filtered);
    }
    return output;
  } finally { budget.releaseMemory(tables.byteLength); }
}
