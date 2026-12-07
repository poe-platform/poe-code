import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { RustQoiDecoder } from "safe-bash-byte-codec-engine";
import { defaultRuntime } from "@poe-code/compression";

export function isQoiBytes(bytes: Uint8Array): boolean {
  return bytes[0] === 113 && bytes[1] === 111 && bytes[2] === 105 && bytes[3] === 102;
}

export function readQoiMetadata(bytes: Uint8Array): ImageMetadata & { magickColorspace?: "RGB" } {
  if (!isQoiBytes(bytes) || bytes.length < 14) throw new Error("Invalid QOI header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(4), height = view.getUint32(8), channels = bytes[12];
  if (!width || !height || !Number.isSafeInteger(width * height * 4)) throw new Error("Invalid QOI dimensions");
  if ((channels !== 3 && channels !== 4) || bytes[13]! > 1) throw new Error("Invalid QOI header");
  return { format: "qoi", width, height, channels, space: "srgb", ...(bytes[13] === 1 ? { magickColorspace: "RGB" as const, gamma: 1 } : {}), depth: "uchar", hasAlpha: channels === 4, density: 72, size: bytes.length };
}

export function decodeQoiImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  const metadata = readQoiMetadata(bytes);
  checkLimitInputPixels(metadata.width, metadata.height, options);
  const data = new Uint8Array(metadata.width * metadata.height * 4);
  const decoder = new RustQoiDecoder(metadata.width * metadata.height, metadata.channels === 4);
  let offset = 0;
  try {
    for (const pixels of decoder.push(bytes.subarray(14), true)) {
      data.set(pixels, offset);
      offset += pixels.length;
    }
  } finally { decoder.close(); }
  return { ...metadata, data };
}

export async function decodeQoiToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  const metadata = readQoiMetadata(await source.read(0, Math.min(14, source.size), { signal }));
  checkLimitInputPixels(metadata.width, metadata.height, options);
  signal.throwIfAborted();
  if (!Number.isSafeInteger(source.size) || source.size < 14) throw new RangeError("Invalid image source size");
  const position = storage.allocate(metadata.width * metadata.height * 4);
  const decoder = new RustQoiDecoder(metadata.width * metadata.height, metadata.channels === 4);
  let offset = 0;
  try {
    for (let at = 14; !decoder.done; at += 4096) {
      const length = Math.min(4096, source.size - at);
      const bytes = await source.read(at, length, { signal });
      signal.throwIfAborted();
      if (!(bytes instanceof Uint8Array) || bytes.length !== length) throw new Error("Truncated QOI source");
      for (const pixels of decoder.push(bytes, at + length === source.size)) {
        await defaultRuntime.yieldTurn(signal);
        signal.throwIfAborted();
        await storage.write(position + offset, pixels, { signal });
        offset += pixels.length;
      }
    }
  } finally { decoder.close(); }
  return { ...metadata, position };
}
