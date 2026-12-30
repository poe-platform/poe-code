import type { GeometryBudget } from "./geometry-budget.js";

export interface HeightImage { width: number; height: number; values: Float64Array }

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte);
}

/** Decode PNG samples without color management: surface() uses stored RGB luminance. */
export async function readHeightImage(bytes: Uint8Array, budget: GeometryBudget): Promise<HeightImage> {
  if (!isPng(bytes)) throw new TypeError("invalid PNG signature");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0, height = 0, depth = 0, color = 0, interlace = 0, ended = false;
  let palette: Uint8Array | undefined;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 12 > bytes.length) throw new TypeError("truncated PNG chunk");
    const length = view.getUint32(offset), end = offset + 8 + length;
    if (end + 4 > bytes.length) throw new TypeError("PNG chunk exceeds input bytes");
    const name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    let crc = 0xffffffff;
    for (let i = offset + 4; i < end; i++) {
      if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
      crc ^= bytes[i]!;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    if (((crc ^ 0xffffffff) >>> 0) !== view.getUint32(end)) throw new TypeError("PNG checksum mismatch");
    if (offset === 8 && name !== "IHDR") throw new TypeError("PNG must start with IHDR");
    if (name === "IHDR") {
      if (offset !== 8 || length !== 13) throw new TypeError("invalid PNG header");
      width = view.getUint32(offset + 8); height = view.getUint32(offset + 12);
      depth = bytes[offset + 16]!; color = bytes[offset + 17]!; interlace = bytes[offset + 20]!;
      const allowed: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!width || !height || !allowed[color]?.includes(depth) || bytes[offset + 18] !== 0 || bytes[offset + 19] !== 0 || interlace > 1) throw new TypeError("invalid PNG image format");
      budget.allocate(width * height, 0);
    } else if (name === "PLTE") {
      if (!length || length % 3 || length > 768) throw new TypeError("invalid PNG palette");
      palette = bytes.subarray(offset + 8, end);
    } else if (name === "IDAT") chunks.push(bytes.slice(offset + 8, end));
    else if (name === "IEND") { if (length) throw new TypeError("invalid PNG end chunk"); ended = true; break; }
    else if ((bytes[offset + 4]! & 32) === 0) throw new TypeError(`unsupported PNG chunk '${name}'`);
    offset = end + 4;
  }
  if (!ended || !chunks.length || color === 3 && !palette) throw new TypeError("incomplete PNG image");
  const channels = color === 2 ? 3 : color === 4 ? 2 : color === 6 ? 4 : 1;
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  let size = 0;
  for (const [x, y, dx, dy] of passes as [number, number, number, number][]) {
    const columns = Math.max(0, Math.ceil((width - x) / dx)), rows = Math.max(0, Math.ceil((height - y) / dy));
    if (columns && rows) size += rows * (1 + Math.ceil(columns * channels * depth / 8));
  }
  const raw = new Uint8Array(size), reader = new Blob(chunks).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const signal = budget.options.signal;
  const abort = (): void => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  let position = 0;
  try {
    signal?.throwIfAborted();
    for (;;) {
      const next = await reader.read(); signal?.throwIfAborted();
      if (next.done) break;
      if (position + next.value.length > size) throw new RangeError("PNG inflated data exceeds image dimensions");
      raw.set(next.value, position); position += next.value.length;
      if (budget.step(next.value.length)) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    if (position !== size) throw new TypeError("truncated PNG image data");
  } finally { signal?.removeEventListener("abort", abort); await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const values = new Float64Array(width * height), pixelBytes = Math.max(1, Math.ceil(channels * depth / 8));
  position = 0;
  for (const [x, y, dx, dy] of passes as [number, number, number, number][]) {
    const columns = Math.max(0, Math.ceil((width - x) / dx)), rows = Math.max(0, Math.ceil((height - y) / dy));
    if (!columns || !rows) continue;
    const stride = Math.ceil(columns * channels * depth / 8);
    let previous = new Uint8Array(stride);
    for (let row = 0; row < rows; row++) {
      const filter = raw[position++]!, line = raw.subarray(position, position + stride); position += stride;
      if (filter > 4) throw new TypeError("invalid PNG row filter");
      for (let i = 0; i < stride; i++) {
        if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
        const a = i >= pixelBytes ? line[i - pixelBytes]! : 0, b = previous[i]!, c = i >= pixelBytes ? previous[i - pixelBytes]! : 0;
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        line[i] = line[i]! + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : filter === 4 ? pa <= pb && pa <= pc ? a : pb <= pc ? b : c : 0);
      }
      const sample = (index: number): number => depth === 16 ? (line[index * 2]! * 256 + line[index * 2 + 1]!) / 257 : depth === 8 ? line[index]! : (line[Math.floor(index * depth / 8)]! >> (8 - depth - index * depth % 8)) & ((1 << depth) - 1);
      for (let column = 0; column < columns; column++) {
        if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
        const first = sample(column * channels);
        let r = first, g = first, b = first;
        if (color === 3) {
          if (first * 3 + 2 >= palette!.length) throw new TypeError("PNG palette index out of bounds");
          r = palette![first * 3]!; g = palette![first * 3 + 1]!; b = palette![first * 3 + 2]!;
        } else if (color === 2 || color === 6) { g = sample(column * channels + 1); b = sample(column * channels + 2); }
        else if (depth < 8) r = g = b = first * 255 / ((1 << depth) - 1);
        values[(height - 1 - y - row * dy) * width + x + column * dx] = (2126 * r + 7152 * g + 722 * b) / 25500;
      }
      previous = line;
    }
  }
  return { width, height, values };
}
