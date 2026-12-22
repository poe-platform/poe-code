import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { transform } from "./audio-fft.js";
import { splitRadix } from "./audio-dialogue-fft.js";
import { parseFilterExpression } from "./filter-expression.js";

function roundEven(value: number): number {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + (lower & 1) : Math.round(value);
}

// The only non-radix-two temporal size is three. Keep the short transform in
// float precision, including the sum/difference before the sine multiplication.
function transformThree(real: Float32Array, imaginary: Float32Array, inverse = false): void {
  const f = Math.fround, sine = f(Math.sqrt(3) / 2);
  const a = inverse ? 2 : 1, b = inverse ? 1 : 2;
  const r = real[0]!, im = imaginary[0]!;
  const sumR = f(real[a]! + real[b]!), sumI = f(imaginary[a]! + imaginary[b]!);
  const diffR = f(f(real[a]! - real[b]!) * sine), diffI = f(f(imaginary[a]! - imaginary[b]!) * sine);
  const centerR = f(r - f(sumR * 0.5)), centerI = f(im - f(sumI * 0.5));
  real[0] = r + sumR; imaginary[0] = im + sumI;
  real[1] = centerR + diffI; imaginary[1] = centerI - diffR;
  real[2] = centerR - diffI; imaginary[2] = centerI + diffR;
}

export async function fftdnoiz(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { sigma: 1, amount: 1, block: 32, overlap: 0.5, method: 0, prev: 0, next: 0, planes: 7, window: 1 };
  const keys = Object.keys(options) as (keyof typeof options)[];
  const ranges = { sigma: [0, 100], amount: [0.01, 1], block: [8, 256], overlap: [0.2, 0.8],
    method: [0, 1], prev: [0, 1], next: [0, 1], planes: [0, 15], window: [0, 22] };
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const name = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    if (!keys.includes(name as keyof typeof options)) throw new Error(`fftdnoiz: unsupported option ${name}`);
    const key = name as keyof typeof options;
    if (separator >= 0) position = keys.indexOf(key) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const [min, max] = ranges[key] as [number, number];
    const value = parseFilterExpression(text, "fftdnoiz", { min, max, default: options[key],
      ...(key === "method" ? { wiener: 0, hard: 1 } : {}),
      ...(key === "window" ? { rect: 0, hann: 1, hanning: 1, hamming: 2, bartlett: 4, bnuttall: 8, tukey: 14 } : {}) });
    if (!text || !Number.isFinite(value) || value < min || value > max) throw new Error(`fftdnoiz: invalid ${key}`);
    options[key] = ["sigma", "amount", "overlap"].includes(key) ? Math.fround(value) : Math.round(value);
  }
  if (![0, 1, 2, 4, 8, 14].includes(options.window)) throw new Error("fftdnoiz: unsupported window");
  const block = options.block, overlap = roundEven(Math.fround(block * options.overlap));
  const half = Math.floor(overlap / 2), step = block - overlap;
  const fftWorkspace = (block & (block - 1)) ? 4 * 2 ** Math.ceil(Math.log2(2 * block - 1)) : 0;
  const count = 1 + options.prev + options.next;
  const splitScratch = fftWorkspace ? 0 : 4 * block * 8 + (block / 2 + 1) * 4;
  const scratch = splitScratch + (2 * count * block * block + 3 * block + fftWorkspace + (count > 1 ? 2 * count : 0)) * 4;
  const f = Math.fround, scale = f(1 / (count * block * block));
  const sigma = f(options.sigma / (count * block * block)), limit = f(1 - options.amount);
  let retained = 0;
  signal?.throwIfAborted(); budget.checkCpu();
  try {
    budget.allocateMemory(scratch);
    const spectra = Array.from({ length: count }, () => ({
      real: new Float32Array(block * block), imaginary: new Float32Array(block * block)
    }));
    const temporalR = new Float32Array(count > 1 ? count : 0), temporalI = new Float32Array(count > 1 ? count : 0);
    const rowR = new Float32Array(block), rowI = new Float32Array(block);
    const workspace = new Float32Array(fftWorkspace), window = new Float32Array(block);
    const packed = new Float64Array(fftWorkspace ? 0 : 2 * block), unpacked = new Float64Array(packed.length);
    const cosine = new Float32Array(fftWorkspace ? 0 : block / 2 + 1);
    for (let i = 0; i < cosine.length; i++) cosine[i] = Math.cos(Math.PI * i / block);
    function transformRow(inverse = false): void {
      if (fftWorkspace) { transform(rowR, rowI, inverse, workspace); return; }
      for (let i = 0; i < block; i++) { packed[2 * i] = rowR[i]!; packed[2 * i + 1] = rowI[i]!; }
      splitRadix(packed, unpacked, cosine, 0, inverse ? -1 : 1, block, 0);
      for (let i = 0; i < block; i++) { rowR[i] = unpacked[2 * i]!; rowI[i] = unpacked[2 * i + 1]!; }
    }
    for (let i = 0; i < block; i++) {
      const angle = 2 * Math.PI * i / block, distance = Math.abs(i - block / 2);
      window[i] = options.window === 0 ? 1 : options.window === 1 ? 0.5 * (1 - Math.cos(angle))
        : options.window === 2 ? 0.54 - 0.46 * Math.cos(angle)
        : options.window === 4 ? 1 - 2 * distance / block
        : options.window === 8 ? 0.3635819 - 0.4891775 * Math.cos(angle) + 0.1365995 * Math.cos(2 * angle) - 0.0106411 * Math.cos(3 * angle)
        : distance < 0.3 * block / 2 ? 1 : 0.5 * (1 + Math.cos(Math.PI * (distance - 0.3 * block / 2) / (0.7 * block / 2)));
    }
    const output: MediaVideoFrame[] = [];
    let work = 0;
    for (const [index, frame] of frames.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const native = frame.native, { width, height } = frame;
      if (!native || native.rgba !== frame.data || native.width !== width || native.height !== height ||
        ![0, 5, 8].includes(native.format)) throw new Error("fftdnoiz: requires retained 8-bit gray, YUV420P or YUV444P input");
      const gray = native.format === 8, subsampled = native.format === 0;
      const chromaWidth = subsampled ? Math.ceil(width / 2) : width;
      const chromaHeight = subsampled ? Math.ceil(height / 2) : height;
      const size = width * height, chromaSize = chromaWidth * chromaHeight;
      if (native.pixels.length !== size + (gray ? 0 : 2 * chromaSize)) throw new Error("fftdnoiz: invalid native pixel length");
      if (!(options.planes & (gray ? 1 : 7))) { output.push(frame); continue; }
      // Borrow only the requested neighbors; the caller already owns/admitted the
      // input frames. Endpoints repeat the nearest input, never a filtered output.
      const neighbors = count === 3 ? [frames[Math.max(0, index - 1)]!, frame, frames[Math.min(frames.length - 1, index + 1)]!]
        : count === 2 ? [frames[options.prev ? Math.max(0, index - 1) : Math.min(frames.length - 1, index + 1)]!, frame]
        : [frame];
      for (const neighbor of neighbors) {
        if (neighbor.width !== width || neighbor.height !== height || neighbor.native?.rgba !== neighbor.data ||
          neighbor.native?.width !== width || neighbor.native?.height !== height ||
          neighbor.native?.format !== native.format || neighbor.native?.pixels.length !== native.pixels.length) {
          throw new Error("fftdnoiz: temporal frames must have matching native layouts");
        }
      }
      const bytes = native.pixels.length + size * 4;
      retained += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(native.pixels.length);
      for (let i = 0; i < pixels.length; i += 65536) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        pixels.set(native.pixels.subarray(i, i + 65536), i);
      }
      for (let plane = 0; plane < (gray ? 1 : 3); plane++) {
        if (!(options.planes & (1 << plane))) continue;
        const w = plane ? chromaWidth : width, h = plane ? chromaHeight : height;
        const offset = plane ? size + (plane - 1) * chromaSize : 0;
        if (w <= half || h <= half) throw new Error("fftdnoiz: plane is too small for block overlap");
        for (let top = 0; top < h; top += step) for (let left = 0; left < w; left += step) {
          // FFmpeg reflects the left side relative to each block, extends the
          // windowed right/bottom edge, and retains only the central rectangle.
          const rw = Math.min(block, w - left + half), rh = Math.min(block, h - top + half);
          for (let z = 0; z < count; z++) {
            const { real, imaginary } = spectra[z]!;
            // The spatial filter permits in-place block updates. Temporal windows
            // must always read the original frames so history stays unchanged.
            const source = count === 1 ? pixels : neighbors[z]!.native!.pixels;
            for (let y = 0; y < block; y++) {
              work += block * (Math.ceil(Math.log2(block)) + 1);
              if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              if (y < rh) {
                for (let x = 0; x < rw; x++) {
                  rowR[x] = f(f(source[offset + Math.abs(top + y - half) * w + left + Math.abs(x - half)]! * scale) * f(window[y]! * window[x]!));
                  rowI[x] = 0;
                }
                for (let x = rw; x < block; x++) { rowR[x] = rowR[rw - 1]!; rowI[x] = 0; }
                transformRow();
              }
              real.set(rowR, y * block); imaginary.set(rowI, y * block);
            }
            for (let x = 0; x < block; x++) {
              work += block * (Math.ceil(Math.log2(block)) + 1);
              if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              for (let y = 0; y < block; y++) { rowR[y] = real[y * block + x]!; rowI[y] = imaginary[y * block + x]!; }
              transformRow();
              for (let y = 0; y < block; y++) { real[y * block + x] = rowR[y]!; imaginary[y * block + x] = rowI[y]!; }
            }
          }
          const { real, imaginary } = spectra[count > 1 ? 1 : 0]!;
          for (let i = 0; i < block * block; i++) {
            work += count * 20;
            if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            if (count > 1) {
              for (let z = 0; z < count; z++) {
                temporalR[z] = spectra[z]!.real[i]!; temporalI[z] = spectra[z]!.imaginary[i]!;
              }
              if (count === 3) transformThree(temporalR, temporalI);
              else transform(temporalR, temporalI);
            }
            for (let z = 0; z < count; z++) {
              const r = count > 1 ? temporalR[z]! : real[i]!, im = count > 1 ? temporalI[z]! : imaginary[i]!;
              const power = f(f(r * r) + f(im * im));
              const factor = options.method ? power < sigma ? limit : 1 : Math.max(limit, f(f(power - sigma) / f(power + 1e-15)));
              if (count > 1) { temporalR[z] = r * factor; temporalI[z] = im * factor; }
              else { real[i] = r * factor; imaginary[i] = im * factor; }
            }
            if (count > 1) {
              if (count === 3) transformThree(temporalR, temporalI, true);
              else transform(temporalR, temporalI, true);
              real[i] = temporalR[1]!; imaginary[i] = temporalI[1]!;
            }
          }
          for (let x = 0; x < block; x++) {
            work += block * Math.ceil(Math.log2(block));
            if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            for (let y = 0; y < block; y++) { rowR[y] = real[y * block + x]!; rowI[y] = imaginary[y * block + x]!; }
            transformRow(true);
            for (let y = 0; y < block; y++) { real[y * block + x] = rowR[y]!; imaginary[y * block + x] = rowI[y]!; }
          }
          for (let y = 0; y < Math.min(step, h - top); y++) {
            work += block * (Math.ceil(Math.log2(block)) + 1);
            if (work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            rowR.set(real.subarray((y + half) * block, (y + half + 1) * block));
            rowI.set(imaginary.subarray((y + half) * block, (y + half + 1) * block));
            transformRow(true);
            for (let x = 0; x < Math.min(step, w - left); x++) {
              const value = f(rowR[x + half]! / f(window[y + half]! * window[x + half]!));
              pixels[offset + (top + y) * w + left + x] = Math.max(0, Math.min(255, roundEven(value)));
            }
          }
        }
      }
      const filtered = { ...native, pixels };
      let data: Uint8Array;
      if (gray) {
        data = new Uint8Array(size * 4);
        for (let i = 0; i < size; i++) {
          if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = pixels[i]!;
          data[i * 4 + 3] = 255;
        }
      } else {
        const conversion = bytes + 128;
        try {
          budget.allocateMemory(conversion);
          data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
        } finally { budget.releaseMemory(conversion); }
      }
      output.push({ ...frame, data, native: { ...filtered, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(scratch + retained); }
}
