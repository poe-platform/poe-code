import { scaleVideoPicture, type MediaVideoFrame, type MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function smartblur(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  if (pixelFormat !== "gray" && pixelFormat !== "gray8" && pixelFormat !== "yuv444p" && pixelFormat !== "yuv420p") {
    throw new Error("smartblur: requires 8-bit grayscale, YUV444P or YUV420P input");
  }
  const keys = ["lr", "ls", "lt", "cr", "cs", "ct"];
  const names = ["luma_radius", "luma_strength", "luma_threshold", "chroma_radius", "chroma_strength", "chroma_threshold"];
  const values = [1, 1, 0, -1, -2, -31];
  let enable: string | undefined;
  for (const [index, option] of (argument ? argument.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? keys[index] : option.slice(0, separator).trim();
    const text = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "enable") { enable = text; continue; }
    const slot = key === undefined ? -1 : Math.max(keys.indexOf(key), names.indexOf(key));
    if (slot < 0) throw new Error(`smartblur: unsupported option ${key ?? option}`);
    const value = parseFilterExpression(text, "smartblur", {});
    const radius = slot % 3 === 0, threshold = slot % 3 === 2;
    const min = radius ? 0.1 : threshold ? -30 : -1;
    const max = radius ? 5 : threshold ? 30 : 1;
    if (!text || !Number.isFinite(value) || value < min || value > max || (threshold && !Number.isInteger(value))) {
      throw new Error(`smartblur: invalid ${key}`);
    }
    values[slot] = threshold ? value : Math.fround(value);
  }
  // Unspecified chroma settings inherit their corresponding luma setting.
  for (let i = 3; i < 6; i++) if (values[i]! < (i === 3 ? 0 : i === 4 ? -1 : -30)) values[i] = values[i - 3]!;
  const output: MediaVideoFrame[] = [];
  for (const [n, frame] of frames.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    if (enable !== undefined && Math.abs(parseFilterExpression(enable, "smartblur enable", {
      n, t: frame.ptsSeconds, w: frame.width, h: frame.height
    })) < 0.5) { output.push(frame); continue; }
    const gray = pixelFormat === "gray" || pixelFormat === "gray8";
    if (!values[1] && (gray || !values[4])) { output.push(frame); continue; }
    const retained = frame.native;
    const native = !gray && retained?.format === (pixelFormat === "yuv420p" ? 0 : 5) && retained.rgba === frame.data &&
      retained.width === frame.width && retained.height === frame.height ? retained : undefined;
    if (!gray && !native) throw new Error(`smartblur: requires retained ${pixelFormat} input`);
    const source = native?.pixels ?? frame.data;
    budget.allocateMemory(source.byteLength + (native ? frame.data.byteLength : 0));
    const pixels = new Uint8Array(source);
    const { width, height } = frame;
    for (let plane = 0; plane < (gray ? 1 : 3); plane++) {
      const slot = plane === 0 ? 0 : 3;
      const radius = values[slot]!, strength = values[slot + 1]!, threshold = values[slot + 2]!;
      const length = Math.floor(radius * 3 + 0.5) | 1;
      if (!strength || length === 1) continue;
      const subsampled = plane > 0 && pixelFormat === "yuv420p";
      const width = subsampled ? Math.ceil(frame.width / 2) : frame.width;
      const height = subsampled ? Math.ceil(frame.height / 2) : frame.height;
      const offset = plane === 0 ? 0 : frame.width * frame.height + (plane - 1) * width * height;
      const middle = (length - 1) / 2;
      const scratchBytes = width * height * 4 + (width + height) * (length + 1) * 4 + length * 16;
      budget.allocateMemory(scratchBytes);
      try {
        const kernel = new Float64Array(length);
        const weights = new Float64Array(length);
        let total = 0;
        for (let i = 0; i < length; i++) total += kernel[i] = Math.exp(-((i - middle) ** 2) / (2 * radius * radius));
        for (let i = 0; i < length; i++) kernel[i] = kernel[i]! / total * strength + (i === middle ? 1 - strength : 0);
        // Clamp edges before quantizing, carrying rounding error between taps.
        const coefficients = async (size: number, scale: number) => {
          const starts = new Int32Array(size);
          const taps = new Int32Array(size * length);
          for (let position = 0; position < size; position++) {
            if (position % 256 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const start = starts[position] = Math.max(0, position - middle);
            weights.fill(0);
            for (let tap = 0; tap < length; tap++) weights[Math.max(0, Math.min(size - 1, position + tap - middle)) - start]! += kernel[tap]!;
            let error = 0;
            for (let tap = 0; tap < Math.min(length, size - start); tap++) {
              const exact = weights[tap]! * scale + error;
              const rounded = Math.round(exact);
              error = exact - rounded;
              taps[position * length + tap] = rounded;
            }
          }
          return { starts, taps };
        };
        const horizontal = await coefficients(width, 16384), vertical = await coefficients(height, 4096);
        const intermediate = new Int32Array(width * height);
        const stride = native ? 1 : 4;
        let work = 0;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if ((work += length) >= 16384) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            const start = horizontal.starts[x]!;
            let sum = 0;
            for (let tap = 0; tap < Math.min(length, width - start); tap++) {
              sum += source[offset + (y * width + start + tap) * stride]! * horizontal.taps[x * length + tap]!;
            }
            intermediate[y * width + x] = Math.min(32767, Math.floor(sum / 128));
          }
        }
        for (let y = 0; y < height; y++) {
          const start = vertical.starts[y]!;
          for (let x = 0; x < width; x++) {
            if ((work += length) >= 16384) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            // swscale uses the scalar output path for the final two rows;
            // elsewhere the x86 fast scaler truncates each product separately.
            const scalar = y >= height - 2;
            let sum = scalar ? 262144 : 4 + Math.floor(length / 2);
            for (let tap = 0; tap < Math.min(length, height - start); tap++) {
              const product = intermediate[(start + tap) * width + x]! * vertical.taps[y * length + tap]!;
              sum += scalar ? product : Math.floor(product / 65536);
            }
            let value = Math.max(0, Math.min(255, Math.floor(sum / (scalar ? 524288 : 8))));
            const index = offset + (y * width + x) * stride;
            const original = source[index]!;
            const difference = original - value, magnitude = Math.abs(difference);
            if (threshold > 0) {
              if (magnitude > 2 * threshold) value = original;
              else if (magnitude > threshold) value = original - Math.sign(difference) * threshold;
            } else if (threshold < 0) {
              if (magnitude <= -threshold) value = original;
              else if (magnitude <= -2 * threshold) value -= Math.sign(difference) * threshold;
            }
            pixels[index] = value;
            if (!native) {
              pixels[index + 1] = pixels[index + 2] = value;
              pixels[index + 3] = 255;
            }
          }
        }
      } finally {
        budget.releaseMemory(scratchBytes);
      }
    }
    if (native) {
      const filtered = { ...native, pixels };
      const scratchBytes = pixels.byteLength + frame.data.byteLength + 128;
      budget.allocateMemory(scratchBytes);
      try {
        const data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
        output.push({ ...frame, data, native: { ...filtered, rgba: data } });
      } finally {
        budget.releaseMemory(scratchBytes);
      }
    } else {
      const { native: ignoredNative, ...rest } = frame;
      output.push({ ...rest, data: pixels });
    }
  }
  return output;
}
