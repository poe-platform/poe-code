import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function lagfun(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal,
  commands: readonly { time: number; action: string; expression: string }[] = []
): Promise<MediaVideoFrame[]> {
  let decay = Math.fround(0.95);
  let planes = 15;
  let enable: string | undefined;
  const update = (key: string | undefined, expression: string): void => {
    if (key !== "decay" && key !== "planes") throw new Error(`lagfun: unsupported option ${key}`);
    if (key === "planes") {
      const flags = expression.trim();
      let mask = flags.startsWith("+") || flags.startsWith("-") ? planes : 0;
      let offset = 0;
      do {
        const remove = flags[offset] === "-";
        if (remove || flags[offset] === "+") offset++;
        const start = offset;
        if (flags[offset] === "+" || flags[offset] === "-") offset++;
        while (offset < flags.length && flags[offset] !== "+" && flags[offset] !== "-") offset++;
        const bits = parseFilterExpression(flags.slice(start, offset), "lagfun", {
          all: -1, none: 0, default: 15, min: 0, max: 15
        });
        if (!Number.isInteger(bits) || bits < -2147483648 || bits > 4294967295) {
          throw new RangeError("lagfun: invalid planes");
        }
        mask = remove ? mask & ~bits : mask | bits;
      } while (offset < flags.length);
      planes = mask;
    } else {
      const value = parseFilterExpression(expression, "lagfun", {
        min: 0, max: 1, default: 0.95, none: 0
      }, undefined, new Float64Array(10), []);
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        throw new RangeError("lagfun: invalid decay");
      }
      decay = Math.fround(value);
    }
  };
  let position = 0;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const part of parts) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["decay", "planes"][position++] : part.slice(0, separator).trim();
    if (separator >= 0) position = position === 0 ? 1 : 0;
    if (key === "enable") { enable = part.slice(separator + 1).trim(); continue; }
    if (key === "threads" || key === "thread_type" || key === "extra_hw_frames") {
      validateWeaveGenericOption(key, part.slice(separator + 1), "lagfun");
      continue;
    }
    update(key, separator < 0 ? part : part.slice(separator + 1));
  }

  const output: MediaVideoFrame[] = [];
  const history: Float32Array[] = [];
  const registers = new Float64Array(10);
  let work = 0;
  let nextCommand = 0;
  for (const [n, frame] of frames.entries()) {
    signal?.throwIfAborted();
    budget.checkCpu();
    while (nextCommand < commands.length && commands[nextCommand]!.time <= frame.ptsSeconds) {
      if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const command = commands[nextCommand++]!;
      try {
        update(command.action, command.expression);
      } catch {
        // Rejected runtime commands retain the active setting and frame history.
      }
    }
    const retained = frame.native;
    const native = retained?.rgba === frame.data && retained.width === frame.width &&
      retained.height === frame.height ? retained : undefined;
    const gray = native ? [8, 29, 30].includes(native.format) : pixelFormat === "gray" || pixelFormat === "gray8";
    const planar = native && [0, 4, 5, 12, 13, 14, 79, 177].includes(native.format) ? native : undefined;
    const float = planar?.format === 79 || planar?.format === 177 || pixelFormat === "gbrap";
    if (!gray && !planar && !float && !["rgb24", "bgr24", "gbrp"].includes(pixelFormat ?? "")) {
      throw new Error("lagfun: only 8-bit or 16-bit grayscale, 8-bit planar YUV and RGB input is supported");
    }
    let enabled = true;
    if (enable !== undefined) {
      const variables = { n, t: frame.ptsSeconds, w: frame.width, h: frame.height, pos: frame.offset ?? NaN };
      // FFmpeg evaluates the timeline twice per frame, retaining expression registers.
      parseFilterExpression(enable, "lagfun enable", variables, undefined, registers);
      enabled = Math.abs(parseFilterExpression(enable, "lagfun enable", variables, undefined, registers)) >= 0.5;
    }
    const planeCount = gray ? 1 : float ? 4 : 3;
    if (!float && !(planes & ((1 << planeCount) - 1))) {
      output.push(frame);
      continue;
    }
    if (output.length && (frame.width !== output[0]!.width || frame.height !== output[0]!.height)) {
      throw new Error("lagfun: frames must have matching dimensions");
    }
    const length = frame.width * frame.height;
    const source = planar ?? (gray ? native : undefined);
    const sampleBytes = float ? 4 : gray && native && [29, 30].includes(native.format) ? 2 : 1;
    const littleEndian = native?.format === 30;
    const byteLength = float ? length * 16 : source?.pixels.length ?? (gray ? length : frame.data.length);
    budget.allocateMemory(byteLength + (source || gray || float ? frame.data.length : 0));
    const pixels = source && source.format !== 79 ? new Uint8Array(source.pixels)
      : gray || float ? new Uint8Array(byteLength) : new Uint8Array(frame.data);
    const view = new DataView(pixels.buffer);
    if (float && source?.format !== 177) {
      const normalize = Math.fround(1 / 65535);
      // swscale negotiates alpha input to float GBRAP; retain native YUV precision.
      for (let index = 0; index < length; index++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const r = frame.data[index * 4]!;
        const g = frame.data[index * 4 + 1]!;
        const b = frame.data[index * 4 + 2]!;
        const y = ((source ? source.pixels[index]! * 512
          : ((8414 * r + 16519 * g + 3208 * b + 524544) >> 9) * 8) - 8192) * 9539 + 8192;
        const u = (source ? source.pixels[length + index]! * 512
          : ((-4865 * r - 9528 * g + 14392 * b + 4194560) >> 9) * 8) - 65536;
        const v = (source ? source.pixels[length * 2 + index]! * 512
          : ((14392 * r - 12061 * g - 2332 * b + 4194560) >> 9) * 8) - 65536;
        view.setFloat32(index * 4, Math.max(0, Math.min(65535, (y - v * 6660 - u * 3209) >> 14)) * normalize, true);
        view.setFloat32((length + index) * 4, Math.max(0, Math.min(65535, (y + u * 16525) >> 14)) * normalize, true);
        view.setFloat32((length * 2 + index) * 4, Math.max(0, Math.min(65535, (y + v * 13075) >> 14)) * normalize, true);
        view.setFloat32((length * 3 + index) * 4, (source ? source.pixels[length * 3 + index]! : frame.data[index * 4 + 3]!) * 256 * normalize, true);
      }
    }
    let offset = 0;
    for (let plane = 0; plane < planeCount; plane++) {
      const chroma = planar && (plane === 1 || plane === 2);
      const width = chroma && [0, 4, 12, 13].includes(planar.format) ? Math.ceil(frame.width / 2) : frame.width;
      const height = chroma && [0, 12].includes(planar.format) ? Math.ceil(frame.height / 2) : frame.height;
      const size = width * height;
      if (planes & (1 << plane)) {
        if (!history[plane]) {
          budget.allocateMemory(size * 4);
          history[plane] = new Float32Array(size);
        }
        const previous = history[plane]!;
        for (let index = 0; index < size; index++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          // Packed RGB negotiates to planar GBR; retain the existing RGBA storage.
          const position = source || gray || float ? offset + index * sampleBytes : index * 4 + [1, 2, 0][plane]!;
          const sample = float ? view.getFloat32(position, true) : sampleBytes === 2 ? view.getUint16(position, littleEndian)
            : gray && !source ? frame.data[index * 4]! : pixels[position]!;
          // Retain float history; FFmpeg rounds only the emitted sample, with ties to even.
          const value = Math.max(sample, Math.fround(previous[index]! * decay));
          previous[index] = value;
          // Disabled frames update history without changing their samples.
          const rounded = enabled ? (value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value)) : sample;
          if (float) view.setFloat32(position, enabled ? value : sample, true);
          else if (sampleBytes === 2) view.setUint16(position, rounded, littleEndian);
          else pixels[position] = rounded;
        }
      }
      offset += size * sampleBytes;
    }
    if (source || gray || float) {
      const filtered = source ? { ...source, pixels, ...(float ? { format: 177, fullRange: 1 } : {}) } : {
        pixels, rgba: frame.data, width: frame.width, height: frame.height, format: float ? 177 : 8, colorspace: 5, fullRange: 1
      };
      const data = scaleVideoPicture({ ...frame, native: filtered }, frame.width, frame.height)!;
      output.push({ ...frame, data, native: { ...filtered, rgba: data } });
    } else {
      const filtered = { ...frame, data: pixels };
      delete filtered.native;
      output.push(filtered);
    }
  }
  for (const plane of history) if (plane) budget.releaseMemory(plane.byteLength);
  return output;
}
