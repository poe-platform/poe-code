import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";
import { defaultRuntime } from "@poe-code/compression";

// Uncompressed Palm bitmaps use a 16-byte header, followed by color information.
export function isPalmBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 16 && bytes[7] === 0
    && ((bytes[6] === 0 || bytes[6] === 0x40)
      && (bytes[8] === 1 && bytes[9] === 0 || [2, 4, 8].includes(bytes[8]!) && bytes[9] === 1)
      || bytes[6] === 4 && bytes[8] === 16 && bytes[9] === 1) && bytes[12] === 0
    && (bytes[13] === 0 || bytes[13] === 0xff) && bytes[14] === 0 && bytes[15] === 0;
}

export function readPalmHeader(bytes: Uint8Array, size = bytes.length) {
  if (!isPalmBytes(bytes)) throw new Error("Unsupported PALM header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(0), height = view.getUint16(2), stride = view.getUint16(4), depth = bytes[8]!;
  // ImageMagick writes the colormap flag at low depths without a table.
  const colorTable = depth === 8 && bytes[6] === 0x40;
  if (colorTable && bytes.length < 18) throw new Error("Truncated PALM palette");
  const paletteEntries = colorTable ? view.getUint16(16) : 0;
  if (colorTable && (!paletteEntries || paletteEntries > 256)) throw new Error("Invalid PALM palette size");
  if (depth === 16) {
    if (bytes.length < 24) throw new Error("Truncated PALM direct color information");
    if (bytes[16] !== 5 || bytes[17] !== 6 || bytes[18] !== 5) throw new Error("Unsupported PALM direct color widths");
  }
  const offset = depth === 16 ? 24 : colorTable ? 18 + paletteEntries * 4 : 16;
  if (!width || !height || stride % 2 || stride < Math.ceil(width * depth / 16) * 2) throw new Error("Invalid PALM dimensions or row size");
  if (size < offset + stride * height) throw new Error("Truncated PALM pixels");
  const metadata: ImageMetadata = { format: "palm", width, height, channels: depth >= 8 ? 3 : 1, space: depth >= 8 ? "srgb" : "b-w", depth: "uchar", bitsPerSample: Math.min(depth, 8), hasAlpha: false, density: 72, size };
  return { metadata, offset, stride, depth, paletteEntries };
}

// Packed samples are most-significant first; rows are padded to 16-bit words.
function* palmPixels(header: ReturnType<typeof readPalmHeader>): Generator<number | Uint8Array, void, number | undefined> {
  const { metadata: { width, height }, offset, stride, depth, paletteEntries } = header;
  const palette = depth === 8 ? new Uint8Array(1024) : undefined;
  if (palette) {
    if (paletteEntries) {
      for (let entry = 0; entry < paletteEntries; entry++) {
        const index = yield 18 + entry * 4;
        if (index === undefined) throw new Error("Truncated PALM palette");
        for (let channel = 0; channel < 3; channel++) {
          const value = yield 19 + entry * 4 + channel;
          if (value === undefined) throw new Error("Truncated PALM palette");
          palette[index * 4 + channel] = value;
        }
        palette[index * 4 + 3] = 255;
      }
    } else {
      for (let index = 0; index < 256; index++) {
        if (index < 215) {
          palette[index * 4] = 255 - Math.floor(index % 108 / 18) * 51;
          palette[index * 4 + 1] = 255 - index % 6 * 51;
          palette[index * 4 + 2] = 255 - (Math.floor(index / 108) * 3 + Math.floor(index % 18 / 6)) * 51;
        } else if (index < 225) {
          const value = [17, 34, 68, 85, 119, 136, 170, 187, 221, 238][index - 215]!;
          palette.fill(value, index * 4, index * 4 + 3);
        } else if (index === 225) palette.fill(192, index * 4, index * 4 + 3);
        else if (index < 230) {
          palette[index * 4] = index < 228 ? 128 : 0;
          palette[index * 4 + 1] = index >= 228 ? 128 : 0;
          palette[index * 4 + 2] = index % 2 ? 128 : 0;
        }
        palette[index * 4 + 3] = 255;
      }
    }
  }
  // Share the existing 4 KiB conversion allowance between palette and pixels.
  const chunkPixels = (4096 - (palette?.length ?? 0)) / 4, samples = 8 / depth, mask = (1 << depth) - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x += chunkPixels) {
      const count = Math.min(chunkPixels, width - x), pixels = new Uint8Array(count * 4);
      if (depth === 16) {
        for (let i = 0; i < count; i++) {
          const position = offset + y * stride + (x + i) * 2;
          const high = yield position, low = yield position + 1;
          if (high === undefined || low === undefined) throw new Error("Truncated PALM pixels");
          const word = high << 8 | low;
          pixels[i * 4] = Math.round((word >> 11) * 255 / 31);
          pixels[i * 4 + 1] = Math.round((word >> 5 & 63) * 255 / 63);
          pixels[i * 4 + 2] = Math.round((word & 31) * 255 / 31);
          pixels[i * 4 + 3] = 255;
        }
        yield pixels;
        continue;
      }
      for (let i = 0; i < count; i += samples) {
        const byte = yield offset + y * stride + (x + i) / samples;
        if (byte === undefined) throw new Error("Truncated PALM pixels");
        for (let sample = 0; sample < Math.min(samples, count - i); sample++) {
          const index = byte >> (8 - depth * (sample + 1)) & mask, dest = (i + sample) * 4;
          if (palette) {
            if (!palette[index * 4 + 3]) throw new Error("Invalid PALM palette index");
            pixels.set(palette.subarray(index * 4, index * 4 + 4), dest);
          } else {
            const value = 255 - index * 255 / mask;
            pixels[dest] = value; pixels[dest + 1] = value; pixels[dest + 2] = value; pixels[dest + 3] = 255;
          }
        }
      }
      yield pixels;
    }
  }
}

export function decodePalmImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  const header = readPalmHeader(bytes), { metadata } = header;
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const data = new Uint8Array(metadata.width * metadata.height * 4), steps = palmPixels(header);
  let step = steps.next(), offset = 0;
  while (!step.done) {
    if (typeof step.value === "number") step = steps.next(bytes[step.value]);
    else { data.set(step.value, offset); offset += step.value.length; step = steps.next(); }
  }
  return { ...metadata, data };
}

export async function decodePalmToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  const reader = new SourceBytes(source, signal, "PALM"), bytes = new Uint8Array(Math.min(24, source.size));
  for (let i = 0; i < bytes.length; i++) bytes[i] = (await reader.at(i))!;
  const header = readPalmHeader(bytes, source.size), { metadata } = header;
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const position = storage.allocate(metadata.width * metadata.height * 4), steps = palmPixels(header);
  await defaultRuntime.yieldTurn(signal);
  signal.throwIfAborted();
  let step = steps.next(), offset = 0;
  while (!step.done) {
    if (typeof step.value === "number") step = steps.next(await reader.at(step.value));
    else {
      signal.throwIfAborted();
      await storage.write(position + offset, step.value, { signal });
      offset += step.value.length;
      await defaultRuntime.yieldTurn(signal);
      signal.throwIfAborted();
      step = steps.next();
    }
  }
  signal.throwIfAborted();
  return { ...metadata, position };
}
