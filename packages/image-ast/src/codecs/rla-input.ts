import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";

export function isRlaBytes(bytes: Uint8Array): boolean {
  return bytes[18] === 0 && bytes[19] === 0 && bytes[20] === 0 && bytes[21] === 3
    && bytes[26] === 255 && bytes[27] === 254;
}

export function readRlaHeader(bytes: Uint8Array, size = bytes.length) {
  if (bytes.length < 740 || !isRlaBytes(bytes)) throw new Error("Invalid RLA header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getInt16(2) - view.getInt16(0) + 1, height = view.getInt16(6) - view.getInt16(4) + 1;
  if (width <= 0 || height <= 0) throw new Error("Invalid RLA dimensions");
  for (let offset = 0; offset < 8; offset += 2) {
    if (view.getInt16(offset) !== view.getInt16(offset + 8)) throw new Error("Unsupported RLA active window");
  }
  const matte = view.getUint16(22);
  if (view.getUint16(18) !== 0 || view.getUint16(20) !== 3 || matte > 1 || view.getUint16(24) !== 0
    || view.getUint16(658) !== 8 || (matte && (view.getUint16(660) !== 0 || view.getUint16(662) !== 8))
    || view.getUint32(736) !== 0) throw new Error("Unsupported RLA pixel layout");
  const channels = matte ? 4 : 3;
  if (size < 740 + height * 4 + height * channels * 4) throw new Error("Truncated RLA scanlines");
  const metadata: ImageMetadata = { format: "rla", width, height, channels, hasAlpha: matte === 1,
    space: "srgb", depth: "uchar", bitsPerSample: 8, density: 72, size };
  return { metadata, size };
}

// The offset table indexes bottom-up scanlines. Each channel has its own byte-counted RLE stream.
function* rlaRows(header: ReturnType<typeof readRlaHeader>): Generator<number | { offset: number; data: Uint8Array }, void, number | undefined> {
  const { metadata: { width, height, channels }, size } = header;
  function* uint(offset: number, length: number): Generator<number, number, number | undefined> {
    if (offset + length > size) throw new Error("Truncated RLA pixels");
    let value = 0;
    for (let i = 0; i < length; i++) {
      const byte = yield offset + i;
      if (byte === undefined) throw new Error("Truncated RLA pixels");
      value = value * 256 + byte;
    }
    return value;
  }
  const row = new Uint8Array(width * channels);
  for (let y = 0; y < height; y++) {
    let offset = yield* uint(740 + y * 4, 4);
    if (offset < 740 + height * 4 || offset >= size) throw new Error("Invalid RLA scanline offset");
    for (let channel = 0; channel < channels; channel++) {
      const length = yield* uint(offset, 2);
      offset += 2;
      const end = offset + length, start = channel * width;
      if (!length || end > size) throw new Error("Invalid RLA channel length");
      let x = 0;
      while (offset < end) {
        const packet = yield* uint(offset++, 1), literal = packet >= 128, count = literal ? 256 - packet : packet + 1;
        if (count > width - x || offset + (literal ? count : 1) > end) throw new Error("Invalid RLA run length");
        if (literal) {
          for (let i = 0; i < count; i++) row[start + x++] = yield* uint(offset++, 1);
        } else {
          row.fill(yield* uint(offset++, 1), start + x, start + x + count);
          x += count;
        }
      }
      if (x !== width) throw new Error("Invalid RLA row length");
    }
    for (let x = 0; x < width; x += 1024) {
      const count = Math.min(1024, width - x), data = new Uint8Array(count * 4);
      for (let i = 0; i < count; i++) {
        data[i * 4] = row[x + i]!;
        data[i * 4 + 1] = row[width + x + i]!;
        data[i * 4 + 2] = row[width * 2 + x + i]!;
        data[i * 4 + 3] = channels === 4 ? row[width * 3 + x + i]! : 255;
      }
      yield { offset: ((height - 1 - y) * width + x) * 4, data };
    }
  }
}

export function decodeRlaImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  const header = readRlaHeader(bytes), { metadata } = header;
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const data = new Uint8Array(metadata.width * metadata.height * 4), steps = rlaRows(header);
  let step = steps.next();
  while (!step.done) {
    if (typeof step.value === "number") step = steps.next(bytes[step.value]);
    else { data.set(step.value.data, step.value.offset); step = steps.next(); }
  }
  return { ...metadata, data };
}

export async function decodeRlaToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  const reader = new SourceBytes(source, signal, "RLA");
  const header = readRlaHeader(await reader.read(0, Math.min(740, source.size)), source.size), { metadata } = header;
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const position = storage.allocate(metadata.width * metadata.height * 4), steps = rlaRows(header);
  let step = steps.next();
  while (!step.done) {
    if (typeof step.value === "number") step = steps.next(await reader.at(step.value));
    else {
      await defaultRuntime.yieldTurn(signal);
      signal.throwIfAborted();
      await storage.write(position + step.value.offset, step.value.data, { signal });
      step = steps.next();
    }
  }
  signal.throwIfAborted();
  return { ...metadata, position };
}
