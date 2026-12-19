import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";
import { wpgPalette } from "./wpg-palette.js";

type Range = { position: number; length: number };
type Palette = Range & { start: number; end: number };
type Bitmap = { metadata: ImageMetadata; position: number; end: number; depth: number; palette?: Palette };

export function isWpgBytes(bytes: Uint8Array): boolean {
  return bytes[0] === 255 && bytes[1] === 87 && bytes[2] === 80 && bytes[3] === 67;
}

// Record lengths use one, three, or five bytes. Skip payloads when inspecting metadata.
function* wpgHeader(size: number, page = 0): Generator<Range, Bitmap, Uint8Array> {
  let position = 0;
  function* read(length: number): Generator<Range, Uint8Array, Uint8Array> {
    if (position + length > size) throw new Error("Truncated WPG record");
    const bytes = yield { position, length }; position += length;
    return bytes;
  }
  function* word(): Generator<Range, number, Uint8Array> {
    const bytes = yield* read(2); return bytes[0]! + bytes[1]! * 256;
  }
  if (!Number.isInteger(page) || page < 0) throw new Error("WPG page out of range");
  const header = yield* read(16);
  if (!isWpgBytes(header) || header[9] !== 0x16) throw new Error("Invalid WPG header");
  if (header[10] !== 1) throw new Error("Unsupported WPG version");
  if (header[12] || header[13]) throw new Error("Encrypted WPG is unsupported");
  position = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(4, true);
  if (position < 16 || position >= size) throw new Error("Invalid WPG data offset");
  let palette: Palette | undefined, selected: Bitmap | undefined, pages = 0;
  while (position < size) {
    const type = (yield* read(1))[0]!;
    let length = (yield* read(1))[0]!;
    if (length === 255) {
      length = yield* word();
      if (length >= 32768) length = (length - 32768) * 65536 + (yield* word());
    }
    const end = position + length;
    if (end > size) throw new Error("Truncated WPG record");
    if (type === 0x0e) {
      if (length < 4) throw new Error("Invalid WPG palette");
      const start = yield* word(), count = yield* word();
      if (start > count || count > 256 || (count - start) * 3 > length - 4) throw new Error("Invalid WPG palette");
      palette = { position, length: (count - start) * 3, start, end: count };
    } else if (type === 0x0b || type === 0x14) {
      if (pages++ === page) {
        const headerLength = type === 0x14 ? 20 : 10;
        if (length < headerLength) throw new Error("Truncated WPG bitmap header");
        const bitmap = yield* read(headerLength), view = new DataView(bitmap.buffer, bitmap.byteOffset, bitmap.byteLength);
        // Rotated type-2 records need a geometric transform, not a different raster decoder.
        if (type === 0x14 && view.getUint16(0, true)) throw new Error("Unsupported WPG bitmap rotation");
        const offset = headerLength - 10, width = view.getUint16(offset, true), height = view.getUint16(offset + 2, true);
        const depth = view.getUint16(offset + 4, true), x = view.getUint16(offset + 6, true), y = view.getUint16(offset + 8, true);
        if (!width || !height) throw new Error("Invalid WPG dimensions");
        if (![1, 2, 4, 8, 24].includes(depth)) throw new Error("Unsupported WPG pixel depth");
        selected = { position, end, depth, ...(palette ? { palette } : {}), metadata: { format: "wpg", width, height, channels: 3,
          space: "srgb", depth: "uchar", hasAlpha: false, density: x && y ? x / 470 * 2.54 : 72,
          ...(x && y ? { resolution: { x: x / 470, y: y / 470, unit: "cm" as const } } : {}), size } };
      }
    }
    position = end;
    if (type === 0x10) break;
  }
  if (!selected) throw new Error("WPG page out of range or missing bitmap");
  return { ...selected, metadata: { ...selected.metadata, pages } };
}

export function readWpgHeader(bytes: Uint8Array, options?: SharpInputOptions): Bitmap {
  const steps = wpgHeader(bytes.length, options?.page);
  let next = steps.next();
  while (!next.done) {
    options?.signal?.throwIfAborted();
    const { position, length } = next.value;
    next = steps.next(bytes.subarray(position, position + length));
  }
  return next.value;
}

export async function readWpgFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions): Promise<Bitmap> {
  const steps = wpgHeader(source.size, options?.page);
  let next = steps.next(), records = 0;
  while (!next.done) {
    signal.throwIfAborted();
    if (++records % 1024 === 0) await defaultRuntime.yieldTurn(signal);
    const { position, length } = next.value, bytes = await source.read(position, length, { signal });
    signal.throwIfAborted();
    if (bytes.length !== length) throw new Error("Truncated WPG source");
    next = steps.next(bytes);
  }
  return next.value;
}

// At most one packed row (width is a 16-bit field) and a 4 KiB output chunk.
function* wpgPixels(header: Bitmap): Generator<number | Uint8Array, void, number | undefined> {
  const { metadata: { width, height }, depth, palette } = header;
  const colors = palette ? new Uint8Array(768) : wpgPalette;
  if (palette) for (let i = 0; i < palette.length; i++) {
    const value = yield palette.position + i;
    if (value === undefined) throw new Error("Truncated WPG palette");
    colors[palette.start * 3 + i] = value;
  }
  const stride = Math.ceil(width * depth / 8), row = new Uint8Array(stride);
  let position = header.position, x = 0, y = 0;
  function* byte(): Generator<number, number, number | undefined> {
    if (position >= header.end) throw new Error("Truncated WPG pixels");
    const value = yield position++;
    if (value === undefined) throw new Error("Truncated WPG pixels");
    return value;
  }
  function* emit(): Generator<Uint8Array, void, number | undefined> {
    for (let start = 0; start < width; start += 1024) {
      const count = Math.min(1024, width - start), pixels = new Uint8Array(count * 4);
      for (let i = 0; i < count; i++) {
        const pixel = start + i, index = depth === 24 ? 0 : (row[Math.floor(pixel * depth / 8)]! >> (8 - depth - pixel * depth % 8)) & ((1 << depth) - 1);
        for (let channel = 0; channel < 3; channel++) pixels[i * 4 + channel] = depth === 24 ? row[pixel * 3 + channel]!
          : depth === 1 ? index * 255 : colors[index * 3 + channel]!;
        pixels[i * 4 + 3] = 255;
      }
      yield pixels;
    }
    y++;
  }
  while (y < height) {
    const token = yield* byte();
    let count = token & 127;
    if (!token) {
      count = yield* byte();
      if (!count || x || !y || count > height - y) throw new Error("Invalid WPG repeated row");
      for (let i = 0; i < count; i++) yield* emit();
      continue;
    }
    let repeated = 0;
    if (token & 128) {
      if (count) repeated = yield* byte();
      else { count = yield* byte(); repeated = 255; }
    }
    if (!count || count > (height - y) * stride - x) throw new Error("Invalid WPG run length");
    for (let i = 0; i < count; i++) {
      row[x++] = token & 128 ? repeated : yield* byte();
      if (x === stride) { yield* emit(); x = 0; }
    }
  }
}

export function decodeWpgImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  const header = readWpgHeader(bytes, options), { metadata } = header;
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const data = new Uint8Array(metadata.width * metadata.height * 4), steps = wpgPixels(header);
  let next = steps.next(), position = 0;
  while (!next.done) {
    options?.signal?.throwIfAborted();
    if (typeof next.value === "number") next = steps.next(bytes[next.value]);
    else { data.set(next.value, position); position += next.value.length; next = steps.next(); }
  }
  return { ...metadata, data };
}

export async function decodeWpgToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  const header = await readWpgFromSource(source, signal, options), { metadata } = header;
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const position = storage.allocate(metadata.width * metadata.height * 4), reader = new SourceBytes(source, signal, "WPG"), steps = wpgPixels(header);
  let next = steps.next(), offset = 0;
  while (!next.done) {
    signal.throwIfAborted();
    if (typeof next.value === "number") next = steps.next(await reader.at(next.value));
    else {
      await defaultRuntime.yieldTurn(signal);
      signal.throwIfAborted();
      await storage.write(position + offset, next.value, { signal });
      signal.throwIfAborted();
      offset += next.value.length; next = steps.next();
    }
  }
  return { ...metadata, position };
}
