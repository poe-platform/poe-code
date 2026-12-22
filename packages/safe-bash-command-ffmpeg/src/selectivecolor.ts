import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function selectivecolor(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal,
  readFilterFile?: (filename: string) => Promise<Uint8Array>
): Promise<MediaVideoFrame[]> {
  const keys = ["correction_method", "reds", "yellows", "greens", "cyans", "blues", "magentas", "whites", "neutrals", "blacks", "psfile"];
  const ranges = ["reds", "greens", "blues", "cyans", "magentas", "yellows", "whites", "neutrals", "blacks"];
  const scratchBytes = 9 * 4 * Float32Array.BYTES_PER_ELEMENT;
  let outputBytes = 0;
  try {
    budget.allocateMemory(scratchBytes);
    const corrections = new Float32Array(9 * 4);
    let psfile: string | undefined;
    let relative = false;
    const parts = argument ? argument.split(":") : [];
    if (parts.at(-1) === "") parts.pop();
    for (const [position, part] of parts.entries()) {
      const separator = part.indexOf("=");
      const key = separator < 0 ? keys[position] : part.slice(0, separator).trim();
      const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
      if (key === "psfile") { psfile = text; continue; }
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
      const channel = ranges.indexOf(key);
      for (let component = 0; component < 4; component++) corrections[channel * 4 + component] = values[component] ?? 0;
    }
    if (psfile !== undefined) {
      if (!readFilterFile) throw new Error("selectivecolor: psfile requires a virtual file reader");
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      // The shared reader bounds input storage before reading the virtual file.
      const bytes = await readFilterFile(psfile);
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (bytes.byteLength < 84) throw new Error("selectivecolor: truncated ASV file");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (view.getUint16(0) !== 1 || view.getUint16(2) > 1) throw new Error("selectivecolor: invalid ASV header");
      relative = view.getUint16(2) === 1;
      // ASV stores a reserved CMYK row, then red/yellow/green/cyan/blue/magenta,
      // white/neutral/black. File settings replace the inline adjustments.
      for (let row = 0; row < 9; row++) {
        const channel = ranges.indexOf(keys[row + 1]!);
        for (let component = 0; component < 4; component++) {
          const value = view.getInt16(12 + row * 8 + component * 2);
          if (value < -100 || value > 100) throw new Error("selectivecolor: invalid ASV percentage");
          corrections[channel * 4 + component] = value / 100;
        }
      }
    }
    for (let channel = 0; channel < 9; channel++) {
      const black = corrections[channel * 4 + 3]!;
      for (let component = 0; component < 3; component++) {
        const adjustment = corrections[channel * 4 + component]!;
        corrections[channel * 4 + component] = Math.fround(-Math.fround(Math.fround(1 + adjustment) * black) - adjustment);
      }
    }

    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (!Number.isSafeInteger(frame.width * frame.height) || frame.data.byteLength !== frame.width * frame.height * 4) {
        throw new Error("selectivecolor: invalid RGBA frame");
      }
      budget.recordFrame(frame.width, frame.height);
      outputBytes += frame.data.byteLength;
      budget.allocateMemory(frame.data.byteLength);
      const data = new Uint8Array(frame.data.byteLength);
      for (let offset = 0; offset < data.length; offset += 4) {
        if (offset % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const red = frame.data[offset]!, green = frame.data[offset + 1]!, blue = frame.data[offset + 2]!;
        const maximum = Math.max(red, green, blue), minimum = Math.min(red, green, blue);
        const middle = red + green + blue - maximum - minimum;
        const primaryWeight = maximum - middle;
        const secondaryWeight = middle - minimum;
        const whiteWeight = minimum > 128 ? 2 * minimum - 255 : 0;
        const blackWeight = maximum < 128 ? 255 - 2 * maximum : 0;
        const neutralWeight = 255 - (Math.abs(2 * maximum - 255) + Math.abs(2 * minimum - 255)) / 2;
        const primary = red === maximum ? 0 : green === maximum ? 1 : 2;
        const secondary = red === minimum ? 3 : green === minimum ? 4 : 5;
        for (let channel = 0; channel < 3; channel++) {
          const sample = frame.data[offset + channel]!;
          // FFmpeg multiplies by a float32 reciprocal rather than dividing by 255.
          const value = Math.fround(sample * Math.fround(1 / 255));
          const headroom = Math.fround(1 - value);
          let adjusted = sample;
          // FFmpeg clips and rounds each color range's contribution independently.
          for (let range = 0; range < 5; range++) {
            const correction = corrections[(range === 0 ? primary : range === 1 ? secondary : range + 4) * 4 + channel]!;
            const delta = relative ? Math.fround(correction * headroom) : correction;
            const weighted = Math.fround(Math.max(-value, Math.min(headroom, delta)) * (range === 0 ? primaryWeight : range === 1 ? secondaryWeight : range === 2 ? whiteWeight : range === 3 ? neutralWeight : blackWeight));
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
  } catch (error) {
    budget.releaseMemory(outputBytes);
    throw error;
  } finally {
    budget.releaseMemory(scratchBytes);
  }
}
