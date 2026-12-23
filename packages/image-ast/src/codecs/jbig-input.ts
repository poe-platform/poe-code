import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import { defaultRuntime } from "@poe-code/compression";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { qmStates } from "./qm-states.js";

// JBIG has no magic number. Require a complete base-layer BIH, including its
// dimensions and reserved bits, before choosing it over the colliding ICO prefix.
export function isJbigBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 20 || bytes[0] !== 0 || bytes[1] !== 0 || bytes[2] !== 1 || bytes[3] !== 0 || bytes[18]! > 15 || bytes[19]! > 127) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Prefer an ICO directory when its first entry has a plausible payload.
  // Keep malformed/truncated directories on the existing ICO validation path.
  const icons = view.getUint16(4, true);
  if (icons && bytes.length >= 22 && view.getUint32(14, true) >= 8 && view.getUint32(18, true) >= 6 + icons * 16) return false;
  return view.getUint32(4) > 0 && view.getUint32(8) > 0 && view.getUint32(12) > 0 && bytes[17] === 0;
}

export function readJbigHeader(bytes: Uint8Array, size: number, options?: SharpInputOptions) {
  options?.signal?.throwIfAborted();
  if (bytes.length < 20) throw new Error("Truncated JBIG header");
  if (bytes[3] !== 0 || bytes[18]! > 15 || bytes[19]! > 127) throw new Error("Invalid JBIG header");
  if (bytes[0] !== 0 || bytes[1] !== 0 || bytes[2] !== 1) throw new Error("Unsupported JBIG resolution layers or bit planes");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(4), height = view.getUint32(8), stripeHeight = view.getUint32(12);
  if (!width || !height || !stripeHeight || !Number.isSafeInteger(width * height * 4)) throw new Error("Invalid JBIG dimensions");
  if (![0, 2, 3, 4, 5, 6].includes(bytes[18]! & 7)) throw new Error("Invalid JBIG stripe order");
  if (bytes[17] !== 0 || (bytes[19]! & 0x20) || (bytes[19]! & 6) === 6) throw new Error("Unsupported JBIG vertical template, variable height or private prediction table");
  if (options?.page !== undefined && options.page !== 0) throw new Error("JBIG page out of range");
  checkLimitInputPixels(width, height, options);
  const metadata: ImageMetadata = { format: "jbig", width, height, channels: 1, space: "b-w", depth: "uchar", bitsPerSample: 1, density: 72, hasAlpha: false, size };
  return { metadata, stripeHeight, twoLines: !!(bytes[19]! & 0x40), typical: !!(bytes[19]! & 8), maxX: bytes[16]! };
}

type Read = { position: number; length: number };

/** ITU-T T.82 §§6.2, 6.5, 6.7 and 6.8: single-plane sequential JBIG1. */
function* jbigPixels(header: ReturnType<typeof readJbigHeader>): Generator<Read | Uint8Array, void, Uint8Array> {
  const { metadata: { width, height, size }, stripeHeight, twoLines, typical } = header;
  const stride = Math.ceil(width / 8), rows = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  const stats = new Uint8Array(1024);
  let position = 20, buffer: Uint8Array = new Uint8Array(), cursor = 0, marker = 0, nonTypical = 1, adaptiveX = 0;
  function* byte(): Generator<Read, number, Uint8Array> {
    if (cursor === buffer.length) {
      if (position >= size!) throw new Error("Truncated JBIG stripe");
      const length = Math.min(4096, size! - position);
      buffer = new Uint8Array(yield { position, length });
      if (buffer.length !== length) throw new Error("Truncated JBIG source");
      position += length; cursor = 0;
    }
    return buffer[cursor++]!;
  }
  function* codedByte(): Generator<Read, number, Uint8Array> {
    if (marker) return 0;
    const value = yield* byte();
    if (value !== 255) return value;
    const code = yield* byte();
    if (code === 0) return 255;
    if (code !== 2 && code !== 3) throw new Error(`Invalid JBIG stripe marker ${code}`);
    marker = code;
    return 0; // T.82 permits omission of trailing zero arithmetic bytes.
  }
  const pixel = (row: Uint8Array, x: number) => x < 0 || x >= width ? 0 : (row[x >>> 3]! >>> (7 - x % 8)) & 1;
  for (let top = 0; top < height; top += stripeHeight) {
    // Floating control segments precede their stripe. Horizontal AT moves at
    // the first line are sufficient for the ordinary sequential encoder.
    let first = yield* byte();
    while (first === 255) {
      const code = yield* byte();
      if (code === 0) break;
      if (code === 2 || code === 3) { marker = code; first = 0; break; }
      if (code !== 6) throw new Error(`Unsupported JBIG control marker ${code}`);
      let line = 0;
      for (let i = 0; i < 4; i++) line = line * 256 + (yield* byte());
      const x = yield* byte(), y = yield* byte();
      if (line !== 0 || y !== 0) throw new Error("Unsupported JBIG template movement");
      if (x < (twoLines ? 5 : 3) || x > header.maxX) throw new Error("Invalid JBIG template offset");
      adaptiveX = x;
      first = yield* byte();
    }
    let a = 0x10000, c = (first * 0x1000000 + (yield* codedByte()) * 0x10000 + (yield* codedByte()) * 256) >>> 0, remaining = 8;
    function* bit(context: number): Generator<Read, number, Uint8Array> {
      const state = stats[context]!, packed = qmStates[state & 127]!, qe = packed >>> 16;
      let value = state >>> 7;
      a -= qe;
      if ((c >>> 16) >= a) {
        c = (c - a * 0x10000) >>> 0;
        if (a < qe) stats[context] = (state & 128) | ((packed >>> 8) & 127);
        else { value ^= 1; stats[context] = (state & 128) ^ (packed & 255); }
        a = qe;
      } else if (a < 0x8000) {
        if (a < qe) { value ^= 1; stats[context] = (state & 128) ^ (packed & 255); }
        else stats[context] = (state & 128) | ((packed >>> 8) & 127);
      } else return value;
      while (a < 0x8000) {
        a *= 2; c = (c * 2) >>> 0;
        if (--remaining === 0) { c = (c + (yield* codedByte()) * 256) >>> 0; remaining = 8; }
      }
      return value;
    }
    for (let y = top; y < Math.min(height, top + stripeHeight); y++) {
      const row = rows[y % 3]!, previous = rows[(y + 2) % 3]!, older = rows[(y + 1) % 3]!;
      row.fill(0);
      if (typical) nonTypical ^= 1 ^ (yield* bit(twoLines ? 0x265 : 0x24d));
      for (let start = 0; start < width; start += 1024) {
        const count = Math.min(1024, width - start), rgba = new Uint8Array(count * 4);
        for (let i = 0; i < count; i++) {
          const x = start + i;
          let value: number;
          if (typical && !nonTypical) value = pixel(previous, x);
          else {
            let context = 0, shift = 0;
            for (let dx = 1; dx <= (twoLines ? 4 : 2); dx++) context |= pixel(row, x - dx) << shift++;
            for (let dx = twoLines ? -3 : -2; dx <= 1; dx++) context |= pixel(previous, x + dx) << shift++;
            context |= (adaptiveX ? pixel(row, x - adaptiveX) : pixel(previous, x + 2)) << shift++;
            if (!twoLines) for (let dx = -1; dx <= 1; dx++) context |= pixel(older, x + dx) << shift++;
            value = yield* bit(context);
          }
          row[x >>> 3] = row[x >>> 3]! | (value << (7 - x % 8));
          rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = value ? 0 : 255;
          rgba[i * 4 + 3] = 255;
        }
        yield rgba;
      }
    }
    while (!marker) yield* codedByte();
    if (marker === 3) { stats.fill(0); rows.forEach(row => row.fill(0)); nonTypical = 1; adaptiveX = 0; }
    marker = 0;
  }
  if (position - buffer.length + cursor !== size) throw new Error("Unexpected trailing JBIG data");
}

export function decodeJbigImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  const header = readJbigHeader(bytes, bytes.length, options), { metadata } = header;
  const data = new Uint8Array(metadata.width * metadata.height * 4), steps = jbigPixels(header);
  let next = steps.next(), offset = 0;
  while (!next.done) {
    options?.signal?.throwIfAborted();
    options?.checkBudget?.();
    if (next.value instanceof Uint8Array) { data.set(next.value, offset); offset += next.value.length; next = steps.next(); }
    else next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length));
  }
  return { ...metadata, data };
}

export async function decodeJbigToStorage(source: ImageByteSource, storage: ImageByteStorage & { readonly memoryBudget?: { reserve(bytes: number): () => void } }, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  const bytes = await source.read(0, Math.min(20, source.size), { signal });
  signal.throwIfAborted();
  const header = readJbigHeader(bytes, source.size, options), { metadata } = header;
  const position = storage.allocate(metadata.width * metadata.height * 4);
  const release = storage.memoryBudget?.reserve(3 * Math.ceil(metadata.width / 8) + 1024 + 3 * 4096);
  try {
    const steps = jbigPixels(header);
    let next = steps.next(), offset = 0;
    while (!next.done) {
      signal.throwIfAborted();
      options?.checkBudget?.();
      if (next.value instanceof Uint8Array) {
        await storage.write(position + offset, next.value, { signal }); offset += next.value.length;
        await defaultRuntime.yieldTurn(signal); next = steps.next();
      } else {
        await defaultRuntime.yieldTurn(signal);
        const bytes = await source.read(next.value.position, next.value.length, { signal });
        signal.throwIfAborted(); next = steps.next(bytes);
      }
    }
    return { ...metadata, position };
  } finally { release?.(); }
}
