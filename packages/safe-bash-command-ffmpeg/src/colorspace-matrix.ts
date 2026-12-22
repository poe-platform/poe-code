import { createWhitepointTables, whitepointMatrices } from "./colorspace-whitepoint.js";
import { createTransferTable, transferCharacteristics } from "./colorspace-transfer.js";
import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

// Kr and Kb from the declared YUV matrix, independent of RGB primaries.
const spaces: Record<string, { id: number; kr: number; kb: number }> = {
  bt709: { id: 1, kr: 0.2126, kb: 0.0722 },
  smpte170m: { id: 6, kr: 0.299, kb: 0.114 },
  bt470bg: { id: 5, kr: 0.299, kb: 0.114 },
  bt2020nc: { id: 9, kr: 0.2627, kb: 0.0593 }
};

export async function colorspaceMatrix(
  frames: MediaVideoFrame[], options: Record<string, string>, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<(MediaVideoFrame & { colorRange: string })[]> {
  const from = spaces[options.ispace!];
  const to = spaces[options.space!];
  if (!from || !to) throw new Error("colorspace: supported matrices are bt709, smpte170m, bt470bg and bt2020nc");
  const primaryConversion = options.iprimaries === "bt470m" && options.primaries === "bt709" &&
    options.itrc === "gamma22" && options.trc === "bt709";
  if (!primaryConversion && ([options.iprimaries, options.primaries].some(value => value !== "bt709") ||
    !Object.hasOwn(transferCharacteristics, options.itrc!) || !Object.hasOwn(transferCharacteristics, options.trc!))) {
    throw new Error("colorspace: requires bt709 primaries with bt709, linear or srgb transfer, or bt470m/gamma22 to bt709");
  }
  if (options.irange !== "tv" || options.range !== "tv" || options.format !== "yuv444p" ||
    options.fast !== "0" && options.fast !== "1") {
    throw new Error("colorspace: requires limited-range yuv444p and fast=0 or fast=1");
  }
  const inputGreen = 1 - from.kr - from.kb;
  const outputGreen = 1 - to.kr - to.kb;
  // Compose limited-range YUV -> RGB -> YUV, then quantize once like FFmpeg's
  // matrix-only path. Keeping native planes avoids an 8-bit RGB round trip.
  const decode = [
    [1, 0, 2 * (1 - from.kr) * 219 / 224],
    [1, -2 * from.kb * (1 - from.kb) / inputGreen * 219 / 224,
      -2 * from.kr * (1 - from.kr) / inputGreen * 219 / 224],
    [1, 2 * (1 - from.kb) * 219 / 224, 0]
  ];
  const encode = [
    [to.kr, outputGreen, to.kb],
    [-to.kr / (2 * (1 - to.kb)) * 224 / 219, -outputGreen / (2 * (1 - to.kb)) * 224 / 219, 112 / 219],
    [112 / 219, -outputGreen / (2 * (1 - to.kr)) * 224 / 219, -to.kb / (2 * (1 - to.kr)) * 224 / 219]
  ];
  const matrix = encode.map(row => [0, 1, 2].map(column => Math.round(16384 *
    (row[0]! * decode[0]![column]! + row[1]! * decode[1]![column]! + row[2]! * decode[2]![column]!))));
  const output: (MediaVideoFrame & { colorRange: string })[] = [];
  const decodeRgb = decode.map(row => row.map(value => Math.round(value * 28672 * 128 / 219)));
  const encodeRgb = encode.map(row => row.map(value => Math.round(value * 219 * 2097152 / 28672)));
  let transfer: Int16Array | undefined;
  let whitepoint: Int16Array | undefined;
  const primaryMatrix = whitepointMatrices[options.wpadapt ?? "bradford"]!;
  let retained = 0;
  try {
    if (primaryConversion && options.fast !== "1") {
      whitepoint = await createWhitepointTables(budget, signal);
    } else if (options.fast !== "1" && options.itrc !== options.trc) {
      transfer = await createTransferTable(options.itrc!, options.trc!, budget, signal);
    }
    for (const frame of frames) {
      signal?.throwIfAborted(); budget.checkCpu();
      const source = frame.native;
      const size = frame.width * frame.height;
      if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
        source.format !== 5 || source.pixels.length !== size * 3) {
        throw new Error("colorspace: requires retained 8-bit YUV444P input");
      }
      if (whitepoint) budget.recordFrame(frame.width, frame.height);
      retained += size * 7;
      budget.allocateMemory(size * 7);
      const pixels = new Uint8Array(size * 3);
      for (let start = 0; start < size; start += 4096) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        for (let i = start; i < Math.min(start + 4096, size); i++) {
          const y = source.pixels[i]! - 16;
          const u = source.pixels[size + i]! - 128;
          const v = source.pixels[2 * size + i]! - 128;
          if (transfer || whitepoint) {
            const table = (whitepoint ?? transfer)!;
            // Quantize YUV -> RGB at 15-bit precision before each transfer lookup.
            let r = table[Math.max(0, Math.min(32767, 2048 + Math.floor(
              (decodeRgb[0]![0]! * y + decodeRgb[0]![2]! * v + 64) / 128)))]!;
            let g = table[Math.max(0, Math.min(32767, 2048 + Math.floor(
              (decodeRgb[1]![0]! * y + decodeRgb[1]![1]! * u + decodeRgb[1]![2]! * v + 64) / 128)))]!;
            let b = table[Math.max(0, Math.min(32767, 2048 + Math.floor(
              (decodeRgb[2]![0]! * y + decodeRgb[2]![1]! * u + 64) / 128)))]!;
            if (whitepoint) {
              const red = r, green = g, blue = b;
              const rr = primaryMatrix[0]!, gr = primaryMatrix[1]!, br = primaryMatrix[2]!;
              r = whitepoint[32768 + Math.max(0, Math.min(32767, 2048 +
                Math.floor((rr[0]! * red + rr[1]! * green + rr[2]! * blue + 8192) / 16384)))]!;
              g = whitepoint[32768 + Math.max(0, Math.min(32767, 2048 +
                Math.floor((gr[0]! * red + gr[1]! * green + gr[2]! * blue + 8192) / 16384)))]!;
              b = whitepoint[32768 + Math.max(0, Math.min(32767, 2048 +
                Math.floor((br[0]! * red + br[1]! * green + br[2]! * blue + 8192) / 16384)))]!;
            }
            for (let plane = 0; plane < 3; plane++) {
              const row = encodeRgb[plane]!;
              const value = Math.floor((row[0]! * r + row[1]! * g + row[2]! * b + 1048576) / 2097152) + (plane ? 128 : 16);
              pixels[plane * size + i] = Math.max(0, Math.min(255, value));
            }
            continue;
          }
          for (let plane = 0; plane < 3; plane++) {
            const row = matrix[plane]!;
            const value = Math.floor((row[0]! * y + row[1]! * u + row[2]! * v + 8192) / 16384) + (plane ? 128 : 16);
            pixels[plane * size + i] = Math.max(0, Math.min(255, value));
          }
        }
      }
      const native = { ...source, pixels, colorspace: to.id, fullRange: 0 };
      // The scaler copies the source planes and RGBA output into its linear memory.
      const scratch = size * 7 + 128;
      let data: Uint8Array;
      try {
        budget.allocateMemory(scratch);
        data = scaleVideoPicture({ ...frame, native }, frame.width, frame.height)!;
        signal?.throwIfAborted(); budget.checkCpu();
      } finally { budget.releaseMemory(scratch); }
      output.push({ ...frame, data, colorRange: "tv", native: { ...native, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(retained + (transfer?.byteLength ?? 0) + (whitepoint?.byteLength ?? 0)); }
}
