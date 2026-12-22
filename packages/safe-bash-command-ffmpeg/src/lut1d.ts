import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function lut1d(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker,
  readFilterFile: (filename: string) => Promise<Uint8Array>, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let filename = "", interpolation = "linear";
  for (const [position, option] of (argument ? argument.split(":") : []).entries()) {
    const equals = option.indexOf("=");
    const key = equals < 0 ? ["file", "interp"][position] : option.slice(0, equals).trim();
    const value = (equals < 0 ? option : option.slice(equals + 1)).trim();
    if (key === "file") filename = value;
    else if (key === "interp") interpolation = value;
    else throw new Error(`lut1d: unsupported option ${option}`);
  }
  if (!filename) throw new Error("lut1d: requires a cube file");
  if (!["nearest", "0", "linear", "1", "cubic", "2", "cosine", "3", "spline", "4"].includes(interpolation)) throw new Error("lut1d: unsupported interpolation");
  const nearest = interpolation === "nearest" || interpolation === "0";
  const spline = interpolation === "spline" || interpolation === "4";
  const cubic = interpolation === "cubic" || interpolation === "2";
  const cosine = interpolation === "cosine" || interpolation === "3";
  await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
  let scratchBytes = 0, outputBytes = 0;
  try {
    const bytes = await readFilterFile(filename);
    // Account for decoded text and temporary line tokens before decoding.
    scratchBytes += bytes.length * 4;
    budget.allocateMemory(bytes.length * 4);
    const text = new TextDecoder().decode(bytes);
    let lut: Float32Array | undefined, rows = 0, lineStart = 0;
    for (let offset = 0; offset <= text.length; offset++) {
      if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      if (offset !== text.length && text[offset] !== "\n") continue;
      const line = text.slice(lineStart, offset).split("#", 1)[0]!.trim();
      lineStart = offset + 1;
      if (!line || line.startsWith("TITLE ")) continue;
      const tokens = line.split(/\s+/u, 4);
      if (tokens[0] === "LUT_1D_SIZE") {
        const size = Number(tokens[1]);
        if (lut || tokens.length !== 2 || !Number.isInteger(size) || size < 2 || size > 65536) {
          throw new Error("lut1d: invalid cube size");
        }
        scratchBytes += size * 3 * Float32Array.BYTES_PER_ELEMENT;
        budget.allocateMemory(size * 3 * Float32Array.BYTES_PER_ELEMENT);
        lut = new Float32Array(size * 3);
      } else {
        if (!lut || tokens.length !== 3 || rows * 3 >= lut.length) throw new Error("lut1d: invalid cube row");
        for (let channel = 0; channel < 3; channel++) {
          const value = Math.fround(Number(tokens[channel]));
          if (!Number.isFinite(value)) throw new Error("lut1d: invalid cube value");
          lut[rows * 3 + channel] = value;
        }
        rows++;
      }
    }
    if (!lut || rows * 3 !== lut.length) throw new Error("lut1d: incomplete cube");
    const scale = Math.fround((rows - 1) / 255);
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (frame.data.length !== frame.width * frame.height * 4) throw new Error("lut1d: invalid RGBA frame");
      budget.recordFrame(frame.width, frame.height);
      outputBytes += frame.data.length;
      budget.allocateMemory(frame.data.length);
      const data = new Uint8Array(frame.data.length);
      for (let start = 0; start < frame.width * frame.height; start += 4096) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        const end = Math.min(start + 4096, frame.width * frame.height);
        for (let pixel = start; pixel < end; pixel++) {
          budget.checkCpu(); signal?.throwIfAborted();
          const offset = pixel * 4;
          for (let channel = 0; channel < 3; channel++) {
            const coordinate = Math.fround(frame.data[offset + channel]! * scale);
            const lower = Math.floor(coordinate), fraction = Math.fround(coordinate - lower);
            let value: number;
            if (nearest) value = lut[Math.min(rows - 1, Math.round(coordinate)) * 3 + channel]!;
            else {
              const a = lut[lower * 3 + channel]!, b = lut[Math.min(lower + 1, rows - 1) * 3 + channel]!;
              if (spline) {
                const previous = lut[Math.max(lower - 1, 0) * 3 + channel]!;
                const next = lut[Math.min(lower + 2, rows - 1) * 3 + channel]!;
                // Half neighboring secants, with FFmpeg's float32 operation order.
                const c1 = Math.fround(0.5 * Math.fround(b - previous));
                const c2 = Math.fround(Math.fround(Math.fround(previous - Math.fround(2.5 * a)) + Math.fround(2 * b)) - Math.fround(0.5 * next));
                const c3 = Math.fround(Math.fround(0.5 * Math.fround(next - previous)) + Math.fround(1.5 * Math.fround(a - b)));
                value = Math.fround(Math.fround(c3 * fraction) + c2);
                value = Math.fround(Math.fround(value * fraction) + c1);
                value = Math.fround(Math.fround(value * fraction) + a);
              } else if (cosine) {
                // Match FFmpeg float arithmetic through cosine weighting and RGB mixing.
                const weight = Math.fround(Math.fround(1 - Math.fround(Math.cos(Math.fround(fraction * Math.PI)))) / 2);
                value = Math.fround(Math.fround(a * Math.fround(1 - weight)) + Math.fround(b * weight));
              } else if (cubic) {
                const previous = lut[Math.max(lower - 1, 0) * 3 + channel]!;
                const next = lut[Math.min(lower + 2, rows - 1) * 3 + channel]!;
                // FFmpeg uses full neighboring secants, with repeated endpoints.
                const tangent = Math.fround(b - previous);
                const c3 = Math.fround(Math.fround(Math.fround(next - b) - previous) + a);
                const c2 = Math.fround(Math.fround(previous - a) - c3);
                value = Math.fround(Math.fround(c3 * fraction) + c2);
                value = Math.fround(Math.fround(value * fraction) + tangent);
                value = Math.fround(Math.fround(value * fraction) + a);
              } else value = Math.fround(a + Math.fround(Math.fround(b - a) * fraction));
            }
            data[offset + channel] = Math.max(0, Math.min(255, Math.trunc(Math.fround(value * 255))));
          }
          data[offset + 3] = frame.data[offset + 3]!;
        }
      }
      const mapped = { ...frame, data };
      delete mapped.native;
      output.push(mapped);
    }
    outputBytes = 0;
    return output;
  } finally { budget.releaseMemory(scratchBytes + outputBytes); }
}
