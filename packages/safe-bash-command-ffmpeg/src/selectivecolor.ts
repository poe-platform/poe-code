import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function selectivecolor(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const keys = ["correction_method", "reds", "yellows", "greens", "cyans", "blues", "magentas", "whites", "neutrals", "blacks"];
  const corrections = Array.from({ length: 8 }, () => [0, 0, 0]);
  let relative = false;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [position, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "correction_method") {
      if (!["absolute", "relative", "0", "1"].includes(text)) throw new Error("selectivecolor: invalid correction_method");
      relative = text === "relative" || text === "1";
      continue;
    }
    if (!key || !keys.includes(key)) throw new Error(`selectivecolor: unsupported option ${key}`);
    const values = text.split(/\s+/).map(Number);
    if (!text || values.length > 4 || values.some(value => !Number.isFinite(value) || value < -1 || value > 1)) {
      throw new RangeError(`selectivecolor: ${key} requires up to four adjustments between -1 and 1`);
    }
    const channel = ["reds", "greens", "blues", "cyans", "magentas", "yellows", "whites", "neutrals"].indexOf(key);
    if (channel < 0) {
      if (values.some(value => value !== 0)) throw new Error(`selectivecolor: nonzero ${key} is not supported`);
      continue;
    }
    const black = Math.fround(values[3] ?? 0);
    for (let component = 0; component < 3; component++) {
      const adjustment = Math.fround(values[component] ?? 0);
      corrections[channel]![component] = Math.fround(-Math.fround(Math.fround(1 + adjustment) * black) - adjustment);
    }
  }

  const output: MediaVideoFrame[] = [];
  for (const frame of frames) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    budget.allocateMemory(frame.data.byteLength);
    const data = new Uint8Array(frame.data.byteLength);
    for (let offset = 0; offset < data.length; offset += 4) {
      if (offset % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const red = frame.data[offset]!, green = frame.data[offset + 1]!, blue = frame.data[offset + 2]!;
      const maximum = Math.max(red, green, blue), minimum = Math.min(red, green, blue);
      const middle = red + green + blue - maximum - minimum;
      const primaryWeight = maximum - middle;
      const secondaryWeight = middle - minimum;
      const whiteWeight = minimum > 128 ? 2 * minimum - 255 : 0;
      const neutralWeight = 255 - (Math.abs(2 * maximum - 255) + Math.abs(2 * minimum - 255)) / 2;
      const primary = corrections[red === maximum ? 0 : green === maximum ? 1 : 2]!;
      const secondary = corrections[red === minimum ? 3 : green === minimum ? 4 : 5]!;
      for (let channel = 0; channel < 3; channel++) {
        const sample = frame.data[offset + channel]!;
        // FFmpeg multiplies by a float32 reciprocal rather than dividing by 255.
        const value = Math.fround(sample * Math.fround(1 / 255));
        const headroom = Math.fround(1 - value);
        let adjusted = sample;
        // FFmpeg clips and rounds each color range's contribution independently.
        for (let range = 0; range < 4; range++) {
          const correction = (range === 0 ? primary : range === 1 ? secondary : corrections[range + 4]!)[channel]!;
          const delta = relative ? Math.fround(correction * headroom) : correction;
          const weighted = Math.fround(Math.max(-value, Math.min(headroom, delta)) * (range === 0 ? primaryWeight : range === 1 ? secondaryWeight : range === 2 ? whiteWeight : neutralWeight));
          const lower = Math.floor(weighted);
          adjusted += weighted - lower === 0.5 ? lower + Math.abs(lower % 2) : Math.round(weighted);
        }
        data[offset + channel] = Math.max(0, Math.min(255, adjusted));
      }
      data[offset + 3] = frame.data[offset + 3]!;
    }
    const filtered = { ...frame, data };
    delete filtered.native;
    output.push(filtered);
  }
  return output;
}
