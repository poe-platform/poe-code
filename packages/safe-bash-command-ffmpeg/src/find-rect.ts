import { parseNetpbmHeader } from "@poe-code/image-ast/portable";
import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type RectFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };
type Plane = { width: number; height: number; pixels: Uint8Array; stride: number };

export async function* findRect(
  frames: Iterable<RectFrame> | AsyncIterable<RectFrame>, argument: string,
  pixelFormat: string | undefined, budget: MediaBudgetTracker,
  readFile: (filename: string) => Promise<Uint8Array>, signal?: AbortSignal
): AsyncGenerator<RectFrame> {
  let object = "";
  const options = { threshold: 0.5, mipmaps: 3, xmin: 0, ymin: 0, xmax: 0, ymax: 0, discard: 0 };
  const names = ["object", ...Object.keys(options)];
  for (const [position, part] of (argument ? argument.split(":") : []).entries()) {
    const equal = part.indexOf("=");
    const name = equal < 0 ? names[position] : part.slice(0, equal);
    const text = (equal < 0 ? part : part.slice(equal + 1)).trim();
    if (name === "object") { object = text; continue; }
    if (!name || !Object.hasOwn(options, name)) throw new Error(`find_rect: unsupported option ${name}`);
    const key = name as keyof typeof options;
    const value = key === "discard" && ["true", "yes", "on"].includes(text) ? 1 :
      key === "discard" && ["false", "no", "off"].includes(text) ? 0 : text ? Number(text) : NaN;
    const minimum = key === "mipmaps" ? 1 : 0;
    const maximum = key === "threshold" || key === "discard" ? 1 : key === "mipmaps" ? 5 : 2147483647;
    if (!Number.isFinite(value) || value < minimum || value > maximum || key !== "threshold" && !Number.isInteger(value)) {
      throw new Error(`find_rect: invalid ${key}`);
    }
    options[key] = key === "threshold" ? Math.fround(value) : value;
  }
  if (!object) throw new Error("find_rect: object filename not set");
  let referenceBytes = 0, frameBytes = 0, work = 0, count = 0;
  let lastX = 0, lastY = 0;
  try {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const bytes = await readFile(object);
    const header = parseNetpbmHeader(bytes);
    if (header.magic !== "P5" || header.maxval > 255) throw new Error("find_rect: object must be an 8-bit binary PGM image");
    const { width, height, maxval } = header;
    let offset = header.dataOffset;
    if (bytes[offset - 2] === 13 && bytes[offset - 1] === 10) offset--;
    const size = width * height;
    if (offset + size > bytes.length) throw new Error("find_rect: truncated object image");
    budget.recordFrame(width, height);
    referenceBytes += size;
    budget.allocateMemory(size);
    const pixels = new Uint8Array(size);
    const factor = Math.floor((255 * 128 + Math.floor(maxval / 2)) / maxval);
    for (let p = 0; p < size; p++) {
      if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      pixels[p] = maxval === 255 ? bytes[offset + p]! : (bytes[offset + p]! * factor + 64) >>> 7;
    }
    const reference: Plane[] = [{ width, height, pixels, stride: 1 }];
    // Allocate each pyramid plane before touching it. Level zero of the video borrows retained pixels.
    const downsample = async (planes: Plane[], referencePlane: boolean): Promise<void> => {
      while (planes.length < options.mipmaps) {
        const source = planes.at(-1)!;
        const w = Math.ceil(source.width / 2), h = Math.ceil(source.height / 2);
        if (referencePlane) referenceBytes += w * h;
        else frameBytes += w * h;
        budget.allocateMemory(w * h);
        const data = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          let sum = 2;
          for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
            const sx = x * 2 + dx, sy = y * 2 + dy;
            if (sx < source.width && sy < source.height) sum += source.pixels[(sy * source.width + sx) * source.stride]!;
          }
          data[y * w + x] = sum >> 2;
        }
        planes.push({ width: w, height: h, pixels: data, stride: 1 });
      }
    };
    await downsample(reference, true);
    for await (const frame of frames) {
      if (count++ % 1024 === 0) await yieldTurn(signal);
      signal?.throwIfAborted(); budget.checkCpu();
      const native = frame.native;
      const retained = native?.rgba === frame.data && native.width === frame.width && native.height === frame.height &&
        [0, 4, 5, 8, 12, 13, 14].includes(native.format) ? native : undefined;
      if (!retained && pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("find_rect: requires retained 8-bit YUV or grayscale input");
      }
      if (width > frame.width || height > frame.height) throw new Error("find_rect: object exceeds frame dimensions");
      const video: Plane[] = [{ width: frame.width, height: frame.height,
        pixels: retained?.pixels ?? frame.data, stride: retained ? 1 : 4 }];
      try {
        await downsample(video, false);
        const xmax = Math.min(options.xmax || frame.width - width, frame.width - width);
        const ymax = Math.min(options.ymax || frame.height - height, frame.height - height);
        let bestX = 0, bestY = 0, bestScore = 2;
        const search = async (level: number, xmin: number, xmax: number, ymin: number, ymax: number,
          coarse: boolean, incumbent: number): Promise<{ x: number; y: number; score: number }> => {
          const haystack = video[level]!, needle = reference[level]!;
          xmax = Math.min(xmax, haystack.width - needle.width);
          ymax = Math.min(ymax, haystack.height - needle.height);
          if (coarse && level + 1 < options.mipmaps) {
            const found = await search(level + 1, Math.floor(xmin / 2), Math.ceil(xmax / 2),
              Math.floor(ymin / 2), Math.ceil(ymax / 2), true, 2);
            xmin = Math.max(xmin, found.x * 2 - 4); xmax = Math.min(xmax, found.x * 2 + 4);
            ymin = Math.max(ymin, found.y * 2 - 4); ymax = Math.min(ymax, found.y * 2 + 4);
          }
          let x = bestX, y = bestY, score = incumbent;
          const n = needle.width * needle.height;
          for (let cy = ymin; cy <= ymax; cy++) for (let cx = xmin; cx <= xmax; cx++) {
            let sumA = 0, sumB = 0, squareA = 0, squareB = 0, product = 0;
            for (let row = 0; row < needle.height; row++) for (let column = 0; column < needle.width; column++) {
              if (work++ % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              const a = needle.pixels[row * needle.width + column]!;
              const b = haystack.pixels[((cy + row) * haystack.width + cx + column) * haystack.stride]!;
              sumA += a; sumB += b; squareA += a * a; squareB += b * b; product += a * b;
            }
            const varianceA = n * squareA - sumA * sumA, varianceB = n * squareB - sumB * sumB;
            // Absolute Pearson correlation also recognizes an inverted reference.
            const correlation = varianceA && varianceB ? Math.fround((n * product - sumA * sumB) /
              (Math.sqrt(varianceA) * Math.sqrt(varianceB))) : 0;
            const candidate = Math.fround(1 - Math.abs(correlation));
            if (candidate < score) { x = cx; y = cy; score = candidate; }
          }
          return { x, y, score };
        };
        const local = await search(0, Math.max(options.xmin, lastX - 8), Math.min(xmax, lastX + 8),
          Math.max(options.ymin, lastY - 8), Math.min(ymax, lastY + 8), false, bestScore);
        ({ x: bestX, y: bestY, score: bestScore } = local);
        ({ x: bestX, y: bestY, score: bestScore } = await search(0, options.xmin, xmax, options.ymin, ymax, true, bestScore));
        if (bestScore > options.threshold) {
          if (!options.discard) yield frame;
          continue;
        }
        lastX = bestX; lastY = bestY;
        const metadataBytes = 768 + Object.keys(frame.filterMetadata ?? {}).length * 16;
        try { budget.allocateMemory(metadataBytes); }
        catch (error) { budget.releaseMemory(metadataBytes); throw error; }
        yield { ...frame, filterMetadata: { ...frame.filterMetadata,
          "lavfi.rect.w": String(width), "lavfi.rect.h": String(height),
          "lavfi.rect.x": String(bestX), "lavfi.rect.y": String(bestY), "lavfi.rect.score": bestScore.toFixed(6)
        } };
      } finally {
        budget.releaseMemory(frameBytes);
        frameBytes = 0;
      }
    }
  } finally {
    budget.releaseMemory(referenceBytes);
  }
}
