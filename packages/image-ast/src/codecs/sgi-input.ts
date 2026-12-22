import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";

export function isSgiBytes(bytes: Uint8Array): boolean {
  return bytes[0] === 1 && bytes[1] === 218;
}

export function readSgiHeader(bytes: Uint8Array, size = bytes.length) {
  if (!isSgiBytes(bytes) || bytes.length < 108 || size < 512) throw new Error("Invalid SGI header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const encoding = bytes[2]!, sampleBytes = bytes[3]!, dimension = view.getUint16(4);
  const width = view.getUint16(6), height = view.getUint16(8), channels = view.getUint16(10);
  if (!width || !height || dimension < 1 || dimension > 3) throw new Error("Invalid SGI dimensions");
  if (encoding > 1 || (sampleBytes !== 1 && (sampleBytes !== 2 || encoding !== 0)) || channels < 1 || channels > 4 || view.getUint32(104) !== 0) {
    throw new Error("Unsupported SGI pixel layout");
  }
  if (size < 512 + (encoding ? height * channels * 8 : width * height * channels * sampleBytes)) throw new Error("Truncated SGI pixels or row tables");
  const metadata: ImageMetadata = { format: "sgi", width, height, channels: channels as 1 | 2 | 3 | 4,
    space: channels < 3 ? "b-w" : "srgb", depth: sampleBytes === 2 ? "ushort" : "uchar", bitsPerSample: sampleBytes * 8,
    density: 72, hasAlpha: channels === 2 || channels === 4, size };
  return { metadata, encoding, sampleBytes, size };
}

// Rows are stored bottom-up in separate channel planes. RLE tables address each row independently.
function* sgiRows(header: ReturnType<typeof readSgiHeader>): Generator<number | { offset: number; data: Uint8Array; data16?: Uint16Array }, void, number | undefined> {
  const { metadata: { width, height, channels, hasAlpha }, encoding, sampleBytes, size } = header;
  function* byte(offset: number): Generator<number, number, number | undefined> {
    if (offset >= size) throw new Error("Truncated SGI pixels");
    const value = yield offset;
    if (value === undefined) throw new Error("Truncated SGI pixels");
    return value;
  }
  function* uint32(offset: number): Generator<number, number, number | undefined> {
    let value = 0;
    for (let i = 0; i < 4; i++) value = value * 256 + (yield* byte(offset + i));
    return value;
  }
  const row = sampleBytes === 2 ? new Uint16Array(width * channels) : new Uint8Array(width * channels);
  for (let y = 0; y < height; y++) {
    for (let channel = 0; channel < channels; channel++) {
      const index = channel * height + y, start = channel * width;
      if (!encoding) {
        for (let x = 0; x < width; x++) {
          const offset = 512 + (index * width + x) * sampleBytes;
          const value = yield* byte(offset);
          row[start + x] = sampleBytes === 2 ? value * 256 + (yield* byte(offset + 1)) : value;
        }
        continue;
      }
      let offset = yield* uint32(512 + index * 4);
      const length = yield* uint32(512 + height * channels * 4 + index * 4), end = offset + length;
      if (offset < 512 + height * channels * 8 || !length || end > size) throw new Error("Invalid SGI row range");
      let x = 0, terminated = false;
      while (offset < end) {
        const packet = yield* byte(offset++), count = packet & 127;
        if (!count) { terminated = true; break; }
        if (count > width - x) throw new Error("Invalid SGI run length");
        const literal = (packet & 128) !== 0;
        if (offset + (literal ? count : 1) > end) throw new Error("Truncated SGI run");
        if (literal) {
          for (let i = 0; i < count; i++) row[start + x++] = yield* byte(offset++);
        } else {
          row.fill(yield* byte(offset++), start + x, start + x + count); x += count;
        }
      }
      if (!terminated || x !== width) throw new Error("Invalid SGI row length or terminator");
    }
    for (let x = 0; x < width; x += 1024 / sampleBytes) {
      const count = Math.min(1024 / sampleBytes, width - x), data = new Uint8Array(count * 4);
      const data16 = sampleBytes === 2 ? new Uint16Array(data.length) : undefined;
      for (let i = 0; i < count; i++) for (let channel = 0; channel < 4; channel++) {
        const plane = channel === 3 ? channels - 1 : channels < 3 ? 0 : channel;
        const value = channel === 3 && !hasAlpha ? sampleBytes === 2 ? 65535 : 255 : row[plane * width + x + i]!;
        data[i * 4 + channel] = sampleBytes === 2 ? Math.round(value / 257) : value;
        if (data16) data16[i * 4 + channel] = value;
      }
      yield { offset: ((height - 1 - y) * width + x) * 4, data, ...(data16 ? { data16 } : {}) };
    }
  }
}

export function decodeSgiImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  const header = readSgiHeader(bytes), { metadata } = header;
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const data = new Uint8Array(metadata.width * metadata.height * 4), steps = sgiRows(header);
  const data16 = header.sampleBytes === 2 ? new Uint16Array(data.length) : undefined;
  let step = steps.next();
  while (!step.done) {
    if (typeof step.value === "number") step = steps.next(bytes[step.value]);
    else {
      data.set(step.value.data, step.value.offset);
      if (data16) data16.set(step.value.data16!, step.value.offset);
      step = steps.next();
    }
  }
  return { ...metadata, data, ...(data16 ? { data16 } : {}) };
}

export async function decodeSgiToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  const header = readSgiHeader(await source.read(0, Math.min(108, source.size), { signal }), source.size), { metadata } = header;
  signal.throwIfAborted();
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const length = metadata.width * metadata.height * 4;
  const position = storage.allocate(length * (header.sampleBytes === 2 ? 3 : 1));
  const storedData16 = header.sampleBytes === 2 ? { position: position + length, length } : undefined;
  // Divide the existing 4 KiB source allowance across planes, so switching channels
  // cannot evict another plane's page. RLE keeps its single reader and validation.
  const planes = header.encoding ? 1 : metadata.channels, pageBytes = Math.floor(4096 / planes);
  const readers = Array.from({ length: planes }, () => new SourceBytes(source, signal, "SGI", pageBytes));
  const steps = sgiRows(header);
  let step = steps.next();
  while (!step.done) {
    if (typeof step.value === "number") {
      const plane = header.encoding ? 0 : Math.floor((step.value - 512) / (metadata.width * metadata.height * header.sampleBytes));
      step = steps.next(await readers[plane]!.at(step.value));
    }
    else {
      signal.throwIfAborted();
      await storage.write(position + step.value.offset, step.value.data, { signal });
      signal.throwIfAborted();
      if (storedData16) {
        await storage.write(storedData16.position + step.value.offset * 2, new Uint8Array(step.value.data16!.buffer), { signal });
        signal.throwIfAborted();
      }
      step = steps.next();
    }
  }
  return { ...metadata, position, ...(storedData16 ? { storedData16 } : {}) };
}
