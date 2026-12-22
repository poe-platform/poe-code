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
  if (!["nearest", "0", "trilinear", "1", "tetrahedral", "2", "pyramid", "3", "prism", "4"].includes(interpolation)) throw new Error("lut3d: unsupported interpolation");
  if (!["first", "0", "all", "1"].includes(clut)) throw new Error("lut3d: unsupported clut mode");
  const pyramid = interpolation === "pyramid" || interpolation === "3";
  const prism = interpolation === "prism" || interpolation === "4";
  const tetrahedral = interpolation === "tetrahedral" || interpolation === "2";
  const nearest = interpolation === "nearest" || interpolation === "0";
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
          const red = Math.fround(frame.data[offset]! * scale);
          const green = Math.fround(frame.data[offset + 1]! * scale);
          const blue = Math.fround(frame.data[offset + 2]! * scale);
          const r = Math.min(size - 1, nearest ? Math.round(red) : Math.floor(red));
          const g = Math.min(size - 1, nearest ? Math.round(green) : Math.floor(green));
          const b = Math.min(size - 1, nearest ? Math.round(blue) : Math.floor(blue));
          // Cube rows advance red first, then green, then blue.
          const corner = (r + size * (g + size * b)) * 3;
          const dr = r < size - 1 ? 3 : 0;
          const dg = g < size - 1 ? size * 3 : 0;
          const db = b < size - 1 ? size * size * 3 : 0;
          let high = red - r, middle = green - g, low = blue - b;
          let first = dr, second = dg;
          if (tetrahedral) {
            // Sort fractions with their cube strides: black -> first -> second -> white.
            if (high < middle) { const f = high; high = middle; middle = f; const d = first; first = second; second = d; }
            if (middle < low) { const f = middle; middle = low; low = f; second = db; }
            if (high < middle) { const f = high; high = middle; middle = f; const d = first; first = second; second = d; }
          }
          for (let channel = 0; channel < 3; channel++) {
            const index = corner + channel;
            let value = lut[index]!;
            if (tetrahedral) {
              // Preserve FFmpeg's float32 weighted-sum order before byte truncation.
              value = Math.fround(Math.fround(value * Math.fround(1 - high)) +
                Math.fround(lut[index + first]! * Math.fround(high - middle)));
              value = Math.fround(value + Math.fround(lut[index + first + second]! * Math.fround(middle - low)));
              value = Math.fround(value + Math.fround(lut[index + dr + dg + db]! * low));
            } else if (prism) {
              const x = Math.fround(red - r), y = Math.fround(green - g), z = Math.fround(blue - b);
              const c010 = lut[index + dg]!, c101 = lut[index + dr + db]!, c111 = lut[index + dr + dg + db]!;
              // Split each red-blue square along its diagonal, then blend the green planes.
              const side = z > x ? db : dr;
              const lower = lut[index + side]!, upper = lut[index + side + dg]!;
              const fromBlack = Math.fround(lower - value), toWhite = Math.fround(c101 - lower);
              const blackCross = Math.fround(Math.fround(Math.fround(value - c010) - lower) + upper);
              const whiteCross = Math.fround(Math.fround(Math.fround(lower - upper) - c101) + c111);
              const blueSlope = z > x ? fromBlack : toWhite, redSlope = z > x ? toWhite : fromBlack;
              const blueCross = z > x ? blackCross : whiteCross, redCross = z > x ? whiteCross : blackCross;
              const greenSlope = Math.fround(c010 - value);
              // Keep FFmpeg's float32 operation order before clipping and byte truncation.
              value = Math.fround(value + Math.fround(blueSlope * z));
              value = Math.fround(value + Math.fround(redSlope * x));
              value = Math.fround(value + Math.fround(greenSlope * y));
              value = Math.fround(value + Math.fround(Math.fround(blueCross * z) * y));
              value = Math.fround(value + Math.fround(Math.fround(redCross * x) * y));
            } else if (pyramid) {
              const x = Math.fround(red - r), y = Math.fround(green - g), z = Math.fround(blue - b);
              const white = lut[index + dr + dg + db]!;
              let cr: number, cg: number, cb: number, cross: number;
              if (y > x && z > x) {
                const c001 = lut[index + db]!, c010 = lut[index + dg]!, c011 = lut[index + dg + db]!;
                cr = Math.fround(white - c011);
                cg = Math.fround(c010 - value);
                cb = Math.fround(c001 - value);
                cross = Math.fround(Math.fround(Math.fround(c011 - c001) - c010) + value);
                cross = Math.fround(Math.fround(cross * y) * z);
              } else if (x > y && z > y) {
                const c001 = lut[index + db]!, c100 = lut[index + dr]!, c101 = lut[index + dr + db]!;
                cr = Math.fround(c100 - value);
                cg = Math.fround(white - c101);
                cb = Math.fround(c001 - value);
                cross = Math.fround(Math.fround(Math.fround(c101 - c001) - c100) + value);
                cross = Math.fround(Math.fround(cross * x) * z);
              } else {
                const c100 = lut[index + dr]!, c010 = lut[index + dg]!, c110 = lut[index + dr + dg]!;
                cr = Math.fround(c100 - value);
                cg = Math.fround(c010 - value);
                cb = Math.fround(white - c110);
                cross = Math.fround(Math.fround(Math.fround(c110 - c100) - c010) + value);
                cross = Math.fround(Math.fround(cross * x) * y);
              }
              // Preserve FFmpeg's float32 sum order, including its face selection on ties.
              value = Math.fround(value + Math.fround(cr * x));
              value = Math.fround(value + Math.fround(cg * y));
              value = Math.fround(value + Math.fround(cb * z));
              value = Math.fround(value + cross);
            } else if (!nearest) {
              // Blend red, green, then blue in FFmpeg's float32 operation order.
              const c00 = mix(value, lut[index + dr]!, red - r);
              const c10 = mix(lut[index + dg]!, lut[index + dg + dr]!, red - r);
              const c01 = mix(lut[index + db]!, lut[index + db + dr]!, red - r);
              const c11 = mix(lut[index + db + dg]!, lut[index + db + dg + dr]!, red - r);
              value = mix(mix(c00, c10, green - g), mix(c01, c11, green - g), blue - b);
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

function mix(a: number, b: number, fraction: number): number {
  return Math.fround(a + Math.fround(Math.fround(b - a) * fraction));
}
