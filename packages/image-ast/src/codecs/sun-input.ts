import type { ImageMetadata, SharpInputOptions, RgbaImage } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { defaultRuntime } from "@poe-code/compression";

export function isSunBytes(bytes: Uint8Array): boolean {
  return bytes[0] === 0x59 && bytes[1] === 0xa6 && bytes[2] === 0x6a && bytes[3] === 0x95;
}

export function readSunHeader(bytes: Uint8Array, size = bytes.length) {
  if (!isSunBytes(bytes) || bytes.length < 32) throw new Error("Invalid SUN header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(4), height = view.getUint32(8);
  if (!width || !height || !Number.isSafeInteger(width * height * 4)) throw new Error("Invalid SUN dimensions");
  const depth = view.getUint32(12), pixelBytes = depth / 8, type = view.getUint32(20);
  const mono = type === 1 && depth === 1;
  const mapType = view.getUint32(24), mapLength = view.getUint32(28);
  const indexed = type === 1 && pixelBytes === 1 && mapType === 1;
  const bgr = type === 1 && pixelBytes === 3, rle = type === 2 && (pixelBytes === 1 || pixelBytes === 3);
  if (indexed ? !mapLength || mapLength > 768 || mapLength % 3 !== 0
    : (!rle && !(type === 1 ? mono || pixelBytes === 1 || pixelBytes === 3 : type === 3 && (pixelBytes === 3 || pixelBytes === 4))) || mapType !== 0 || mapLength !== 0)
    throw new Error("Unsupported SUN pixel layout");
  const stride = Math.ceil(width * depth / 16) * 2, offset = 32 + mapLength;
  const length = rle ? view.getUint32(16) : stride * height;
  if (!length || size - offset < length) throw new Error("Truncated SUN pixels or palette");
  const channels = !indexed && (mono || pixelBytes === 1) ? 1 : pixelBytes === 4 ? 4 : 3;
  const metadata: ImageMetadata = { format: "sun", width, height, channels, space: channels === 1 ? "b-w" : "srgb", depth: "uchar", bitsPerSample: mono ? 1 : 8, density: 72, hasAlpha: channels === 4, size, ...(indexed ? { isPalette: true } : {}) };
  return { metadata, stride, bgr, mono, pixelBytes, offset, mapLength, rle, length };
}

function* sunEntrySteps(size: number, page = 0): Generator<{ position: number; length: number }, ReturnType<typeof readSunHeader> & { position: number }, Uint8Array> {
  if (!Number.isSafeInteger(size) || size < 32) throw new Error("Invalid SUN header");
  if (!Number.isInteger(page) || page < 0) throw new Error("SUN page out of range");
  let position = 0, pages = 0, selected: (ReturnType<typeof readSunHeader> & { position: number }) | undefined;
  while (position < size) {
    if (size - position < 32) throw new Error("Truncated SUN header");
    const bytes = yield { position, length: 32 };
    if (bytes.length !== 32) throw new Error("Truncated SUN header");
    const header = readSunHeader(bytes, size - position);
    if (pages === page) selected = { ...header, position };
    position += header.offset + header.length;
    pages++;
  }
  if (!selected) throw new Error("SUN page out of range");
  return { ...selected, metadata: { ...selected.metadata, size, ...(pages > 1 ? { pages } : {}) } };
}

export function readSunEntry(bytes: Uint8Array, options?: SharpInputOptions) {
  options?.signal?.throwIfAborted();
  const steps = sunEntrySteps(bytes.length, options?.page);
  let next = steps.next();
  while (!next.done) {
    options?.signal?.throwIfAborted();
    const { position, length } = next.value;
    next = steps.next(bytes.subarray(position, position + length));
  }
  return next.value;
}

export async function readSunFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions) {
  signal.throwIfAborted();
  const steps = sunEntrySteps(source.size, options?.page);
  let next = steps.next(), headers = 0;
  while (!next.done) {
    if (++headers % 128 === 0) await defaultRuntime.yieldTurn(signal);
    const { position, length } = next.value, bytes = await source.read(position, length, { signal });
    signal.throwIfAborted();
    next = steps.next(bytes);
  }
  return next.value;
}

// Type 1 stores monochrome, grayscale, indices or BGR; type 3 stores RGB or ARGB. Rows are top-first and word-aligned.
function* sunPixels(header: ReturnType<typeof readSunHeader>): Generator<{ position: number; length: number } | Uint8Array, void, Uint8Array> {
  const { metadata: { width, height, channels }, stride, bgr, mono, pixelBytes, offset, mapLength } = header;
  if (header.rle) {
    let offset = 32, bytes: Uint8Array = new Uint8Array(0), index = 0, remaining = 0, value = 0;
    function* byte(): Generator<{ position: number; length: number }, number, Uint8Array> {
      if (index === bytes.length) {
        if (offset === 32 + header.length) throw new Error("Truncated SUN pixels");
        bytes = yield { position: offset, length: Math.min(4096, 32 + header.length - offset) };
        offset += bytes.length; index = 0;
      }
      return bytes[index++]!;
    }
    // Type 2 uses 0x80, count, value runs (count + 1 samples), or 0x80, 0
    // for a literal 0x80. Runs include padding and may cross row boundaries.
    for (let y = 0; y < height; y++) for (let x = 0; x < stride; x += 1024 * channels) {
      const count = Math.min(1024 * channels, stride - x), pixels = Math.floor(Math.min(count, Math.max(0, width * channels - x)) / channels);
      const data = new Uint8Array(pixels * 4);
      for (let i = 0; i < count; i++) {
        if (!remaining) {
          value = yield* byte(); remaining = 1;
          if (value === 128) {
            const count = yield* byte();
            if (count) { remaining = count + 1; value = yield* byte(); }
          }
          if (remaining > stride * height - (y * stride + x + i)) throw new Error("Invalid SUN run length");
        }
        remaining--;
        if (i < pixels * channels) {
          const pixel = Math.floor(i / channels) * 4;
          if (channels === 1) data[pixel] = data[pixel + 1] = data[pixel + 2] = value;
          else data[pixel + 2 - i % channels] = value;
          data[pixel + 3] = 255;
        }
      }
      if (data.length) yield data;
    }
    return;
  }
  // Copy the component planes: retained sources may reuse their read buffer.
  const palette = mapLength ? new Uint8Array(yield { position: 32, length: mapLength }) : undefined;
  const colors = mapLength / 3;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x += 1024) {
    const count = Math.min(1024, width - x), data = new Uint8Array(count * 4);
    const bytes = yield { position: offset + y * stride + (mono ? x / 8 : x * pixelBytes), length: mono ? Math.ceil(count / 8) : count * pixelBytes };
    for (let i = 0; i < count; i++) {
      if (mono) {
        // Most-significant bit first; a set bit is black, a clear bit is white.
        const gray = bytes[i >> 3]! & (0x80 >> (i % 8)) ? 0 : 255;
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = gray;
        data[i * 4 + 3] = 255;
        continue;
      }
      if (palette) {
        const index = bytes[i]!;
        if (index >= colors) throw new Error("Invalid SUN palette index");
        data[i * 4] = palette[index]!;
        data[i * 4 + 1] = palette[colors + index]!;
        data[i * 4 + 2] = palette[colors * 2 + index]!;
        data[i * 4 + 3] = 255;
        continue;
      }
      const rgb = i * channels + (channels === 4 ? 1 : 0);
      data[i * 4] = bytes[rgb + (bgr ? 2 : 0)]!;
      data[i * 4 + 1] = bytes[rgb + (channels === 1 ? 0 : 1)]!;
      data[i * 4 + 2] = bytes[rgb + (channels === 1 || bgr ? 0 : 2)]!;
      data[i * 4 + 3] = channels === 4 ? bytes[i * channels]! : 255;
    }
    yield data;
  }
}

export function decodeSunImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  options?.signal?.throwIfAborted();
  const header = readSunEntry(bytes, options), { metadata } = header;
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const data = new Uint8Array(metadata.width * metadata.height * 4), steps = sunPixels(header);
  let next = steps.next(), offset = 0;
  while (!next.done) {
    options?.signal?.throwIfAborted();
    if (next.value instanceof Uint8Array) { data.set(next.value, offset); offset += next.value.length; next = steps.next(); }
    else next = steps.next(bytes.subarray(header.position + next.value.position, header.position + next.value.position + next.value.length));
  }
  return { ...metadata, data };
}

export async function decodeSunToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  const header = await readSunFromSource(source, signal, options), { metadata } = header;
  signal.throwIfAborted();
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const position = storage.allocate(metadata.width * metadata.height * 4), steps = sunPixels(header);
  let next = steps.next(), offset = 0;
  while (!next.done) {
    signal.throwIfAborted();
    if (next.value instanceof Uint8Array) {
      await storage.write(position + offset, next.value, { signal }); offset += next.value.length;
      await defaultRuntime.yieldTurn(signal);
      next = steps.next();
    } else {
      const bytes = await source.read(header.position + next.value.position, next.value.length, { signal });
      signal.throwIfAborted();
      if (!(bytes instanceof Uint8Array) || bytes.length !== next.value.length) throw new Error("Truncated SUN source");
      next = steps.next(bytes);
    }
  }
  return { ...metadata, position };
}
