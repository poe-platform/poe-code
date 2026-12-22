import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

// Limited-range BT.601 RGB -> YUV, quantized at 21 bits with RGB white = 28672.
const encode = [[4789, 9403, 1826], [-2765, -5427, 8192], [8192, -6860, -1332]];

function roundedSample(value: number): number {
  const scaled = value * 28672;
  return Math.max(-32768, Math.min(32767,
    scaled - Math.floor(scaled) === 0.5 ? 2 * Math.round(scaled / 2) : Math.round(scaled)));
}

export async function colorspaceBt601(
  frames: MediaVideoFrame[], dither: boolean, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<(MediaVideoFrame & { colorRange: string })[]> {
  signal?.throwIfAborted(); budget.checkCpu();
  const output: (MediaVideoFrame & { colorRange: string })[] = [];
  let retained = 0, scratch = 0, work = 0;
  try {
    // Independent linearize/delinearize tables preserve rounding around the primary transform.
    scratch = 32768 * 4;
    budget.allocateMemory(scratch);
    const linear = new Int16Array(32768), gamma = new Int16Array(32768);
    for (let i = 0; i < 32768; i++) {
      if (i % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const v = (i - 2048) / 28672;
      const l = v <= -0.081 ? -Math.pow((1 - 1.099 - v) / 1.099, 1 / 0.45)
        : v < 0.081 ? v / 4.5 : Math.pow((v + 1.099 - 1) / 1.099, 1 / 0.45);
      const g = v <= -0.018 ? -1.099 * Math.pow(-v, 0.45) + 0.099
        : v < 0.018 ? v * 4.5 : 1.099 * Math.pow(v, 0.45) - 0.099;
      linear[i] = roundedSample(l);
      gamma[i] = roundedSample(g);
    }
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const { width, height, native } = frame, size = width * height;
      if (!native || native.format !== 68 || native.rgba !== frame.data || native.width !== width || native.height !== height ||
        native.pixels.length !== size * 6) throw new Error("colorspace: requires retained 10-bit YUV444P input");
      budget.recordFrame(width, height);
      budget.checkSamples(work += size * 3);
      retained += size * 7;
      budget.allocateMemory(size * 7);
      const pixels = new Uint8Array(size * 3);
      const words = new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength);
      const errorBytes = dither ? (width + 2) * 6 * 4 : 0;
      scratch += errorBytes;
      budget.allocateMemory(errorBytes);
      // Two padded rows per plane: no full-frame RGB or diffusion buffers.
      let errors = dither ? Array.from({ length: 6 }, () => new Int32Array(width + 2).fill(1048576)) : undefined;
      for (let i = 0; i < size; i++) {
        if (i % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const y = words.getUint16(i * 2, true) - 64;
        const u = words.getUint16((size + i) * 2, true) - 512;
        const v = words.getUint16((2 * size + i) * 2, true) - 512;
        // BT.709 YUV -> RGB at 15-bit precision; LUT indexing clips its headroom.
        const r = linear[Math.max(0, Math.min(32767, 2048 + ((16758 * y + 25802 * v + 256) >> 9)))]!;
        const g = linear[Math.max(0, Math.min(32767, 2048 + ((16758 * y - 3069 * u - 7670 * v + 256) >> 9)))]!;
        const b = linear[Math.max(0, Math.min(32767, 2048 + ((16758 * y + 30402 * u + 256) >> 9)))]!;
        // D65 BT.709 -> BT.470BG primaries at 14 bits. Only green's x changes
        // (.300 -> .290); red (.640,.330), blue (.150,.060), and white are shared.
        const red = gamma[Math.max(0, Math.min(32767, 2048 + ((15693 * r + 691 * g + 8192) >> 14)))]!;
        const green = gamma[Math.max(0, Math.min(32767, 2048 + g))]!;
        const blue = gamma[Math.max(0, Math.min(32767, 2048 + ((16580 * b - 196 * g + 8192) >> 14)))]!;
        const x = i % width + 1, row = Math.floor(i / width) % 2;
        for (let plane = 0; plane < 3; plane++) {
          const coefficients = encode[plane]!;
          const current = errors?.[plane * 2 + row], next = errors?.[plane * 2 + 1 - row];
          const value = coefficients[0]! * red + coefficients[1]! * green + coefficients[2]! * blue + (current?.[x] ?? 1048576);
          pixels[plane * size + i] = Math.max(0, Math.min(255, (plane ? 128 : 16) + (value >> 21)));
          if (current && next) {
            // Diffuse the fixed-point rounding remainder, including at clipped output values.
            const error = (value & 2097151) - 1048576;
            current[x + 1]! += (error * 7 + 8) >> 4;
            next[x - 1]! += (error * 3 + 8) >> 4;
            next[x]! += (error * 5 + 8) >> 4;
            next[x + 1]! += (error + 8) >> 4;
            current[x] = 1048576;
          }
        }
      }
      errors = undefined;
      budget.releaseMemory(errorBytes); scratch -= errorBytes;
      const converted = { ...native, pixels, format: 5, colorspace: 5, fullRange: 0 };
      const scaleBytes = size * 7 + 128;
      scratch += scaleBytes; budget.allocateMemory(scaleBytes);
      const data = scaleVideoPicture({ ...frame, native: converted }, width, height)!;
      signal?.throwIfAborted(); budget.checkCpu();
      budget.releaseMemory(scaleBytes); scratch -= scaleBytes;
      output.push({ ...frame, data, colorRange: "tv", native: { ...converted, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(retained + scratch); }
}
