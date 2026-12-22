import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function lut3d(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker,
  readFilterFile: (filename: string) => Promise<Uint8Array>, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let filename = "", interpolation = "tetrahedral", clut = "all";
  for (const [position, option] of (argument ? argument.split(":") : []).entries()) {
    const equals = option.indexOf("=");
    const key = equals < 0 ? ["file", "interp", "clut"][position] : option.slice(0, equals).trim();
    const value = (equals < 0 ? option : option.slice(equals + 1)).trim();
    if (key === "file") filename = value;
    else if (key === "interp") interpolation = value;
    else if (key === "clut") clut = value;
    else throw new Error(`lut3d: unsupported option ${option}`);
  }
  if (!filename) throw new Error("lut3d: requires a cube file");
  if (!["nearest", "0"].includes(interpolation)) throw new Error("lut3d: unsupported interpolation");
  if (!["first", "0", "all", "1"].includes(clut)) throw new Error("lut3d: unsupported clut mode");
  await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
  let scratchBytes = 0, outputBytes = 0;
  try {
    const bytes = await readFilterFile(filename);
    // Reserve decoded text and temporary line tokens before decoding.
    scratchBytes += bytes.length * 4;
    budget.allocateMemory(bytes.length * 4);
    const text = new TextDecoder().decode(bytes);
    let lut: Float32Array | undefined, size = 0, rows = 0, lineStart = 0;
    for (let offset = 0; offset <= text.length; offset++) {
      if (offset % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      if (offset !== text.length && text[offset] !== "\n") continue;
      const line = text.slice(lineStart, offset).split("#", 1)[0]!.trim();
      lineStart = offset + 1;
      if (!line || line.startsWith("TITLE ")) continue;
      const tokens = line.split(/\s+/u, 4);
      if (tokens[0] === "LUT_3D_SIZE") {
        size = Number(tokens[1]);
        if (lut || tokens.length !== 2 || !Number.isInteger(size) || size < 2 || size > 256) {
          throw new Error("lut3d: invalid cube size");
        }
        scratchBytes += size ** 3 * 3 * Float32Array.BYTES_PER_ELEMENT;
        budget.allocateMemory(size ** 3 * 3 * Float32Array.BYTES_PER_ELEMENT);
        lut = new Float32Array(size ** 3 * 3);
      } else {
        if (!lut || tokens.length !== 3 || rows * 3 >= lut.length) throw new Error("lut3d: invalid cube row");
        for (let channel = 0; channel < 3; channel++) {
          const value = Math.fround(Number(tokens[channel]));
          if (!Number.isFinite(value)) throw new Error("lut3d: invalid cube value");
          lut[rows * 3 + channel] = value;
        }
        rows++;
      }
    }
    if (!lut || rows * 3 !== lut.length) throw new Error("lut3d: incomplete cube");
    const scale = Math.fround((size - 1) / 255);
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (frame.data.length !== frame.width * frame.height * 4) throw new Error("lut3d: invalid RGBA frame");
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
          const red = Math.min(size - 1, Math.round(Math.fround(frame.data[offset]! * scale)));
          const green = Math.min(size - 1, Math.round(Math.fround(frame.data[offset + 1]! * scale)));
          const blue = Math.min(size - 1, Math.round(Math.fround(frame.data[offset + 2]! * scale)));
          // Cube rows advance red first, then green, then blue.
          const corner = (red + size * (green + size * blue)) * 3;
          for (let channel = 0; channel < 3; channel++) {
            data[offset + channel] = Math.max(0, Math.min(255, Math.trunc(Math.fround(lut[corner + channel]! * 255))));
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
