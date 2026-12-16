import { defaultRuntime } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { SourceBytes } from "./storage-source.js";

export function isFitsBytes(bytes: Uint8Array): boolean {
  return "SIMPLE  =".split("").every((char, index) => bytes[index] === char.charCodeAt(0));
}

interface FitsHeader {
  metadata: ImageMetadata;
  offset: number;
  bitpix: number;
  scale: number;
  zero: number;
  minimum: number;
  maximum: number;
}

function* fitsHeader(size: number, page = 0): Generator<number, FitsHeader, number | undefined> {
  const values = new Map<string, string>();
  let offset = 0;
  while (true) {
    if (offset + 80 > size) throw new Error("Truncated FITS header");
    let card = "";
    for (let i = 0; i < 80; i++) {
      const byte = yield offset++;
      if (byte === undefined) throw new Error("Truncated FITS header");
      card += String.fromCharCode(byte);
    }
    const key = card.slice(0, 8).trim();
    if (key === "END") break;
    if (card[8] === "=" && ["SIMPLE", "BITPIX", "NAXIS", "NAXIS1", "NAXIS2", "NAXIS3", "NAXIS4", "BSCALE", "BZERO", "DATAMIN", "DATAMAX"].includes(key)) {
      values.set(key, card.slice(10).split("/")[0]!.trim());
    }
  }
  const number = (key: string, fallback?: number) => Number(values.get(key)?.replaceAll("D", "E") ?? fallback);
  const bitpix = number("BITPIX"), axes = number("NAXIS"), scale = number("BSCALE", 1), zero = number("BZERO", 0);
  if (values.get("SIMPLE") !== "T" || ![8, 16, 32, 64, -32, -64].includes(bitpix) || ![1, 2, 3, 4].includes(axes)) throw new Error("Unsupported FITS primary image layout");
  const width = number("NAXIS1"), height = axes === 1 ? 1 : number("NAXIS2");
  let pages = 1;
  for (let axis = 3; axis <= axes; axis++) {
    const length = number(`NAXIS${axis}`);
    if (!Number.isSafeInteger(length) || length <= 0) throw new Error("Invalid FITS dimensions");
    pages *= length;
  }
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 || !Number.isSafeInteger(width * height * pages * 16)) throw new Error("Invalid FITS dimensions");
  if (!Number.isSafeInteger(page) || page < 0 || page >= pages) throw new RangeError("FITS page out of range");
  const minimum = number("DATAMIN", 0), maximum = number("DATAMAX", bitpix > 0 ? 2 ** bitpix - 1 : 0);
  if (![scale, zero, minimum, maximum].every(Number.isFinite)) throw new Error("Invalid FITS scaling");
  offset = Math.ceil(offset / 2880) * 2880;
  const planeBytes = width * height * Math.abs(bitpix) / 8;
  if (size - offset < planeBytes * pages) throw new Error("Truncated FITS raster");
  const depth = bitpix === 8 ? "uchar" : bitpix === 16 ? "short" : bitpix === 32 ? "int" : bitpix === -32 ? "float" : "double";
  return { metadata: { format: "fits", width, height, channels: 1, depth, space: "b-w", hasAlpha: false, density: 72, bitsPerSample: Math.abs(bitpix), size, ...(pages > 1 ? { pages } : {}) }, offset: offset + page * planeBytes, bitpix, scale, zero, minimum, maximum };
}

export function readFitsHeader(bytes: Uint8Array, page?: number) {
  const steps = fitsHeader(bytes.length, page); let next = steps.next();
  while (!next.done) next = steps.next(bytes[next.value]);
  return next.value;
}

export async function readFitsFromSource(source: ImageByteSource, signal: AbortSignal, page?: number) {
  const reader = new SourceBytes(source, signal, "FITS"), steps = fitsHeader(source.size, page); let next = steps.next();
  while (!next.done) next = steps.next(await reader.at(next.value));
  return next.value;
}

function fitsSample(view: DataView, at: number, bitpix: number): number {
  switch (bitpix) {
    case 8: return view.getUint8(at);
    case 16: return view.getInt16(at);
    case 32: return view.getInt32(at);
    case 64: return Number(view.getBigInt64(at));
    case -32: return view.getFloat32(at);
    default: return view.getFloat64(at);
  }
}

// Floating rasters without an explicit range use their finite sample extrema.
function fitsExtrema(bytes: Uint8Array, bitpix: number, extrema: { minimum: number; maximum: number }) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at < bytes.length; at += Math.abs(bitpix) / 8) {
    const value = fitsSample(view, at, bitpix);
    if (Number.isFinite(value)) { extrema.minimum = Math.min(extrema.minimum, value); extrema.maximum = Math.max(extrema.maximum, value); }
  }
}

function fitsPixels(bytes: Uint8Array, header: FitsHeader) {
  const { bitpix, scale, zero, minimum, maximum } = header, sampleBytes = Math.abs(bitpix) / 8;
  const data = new Uint8Array(bytes.length / sampleBytes * 4);
  const data16 = bitpix !== 8 || scale !== 1 || zero !== 0 ? new Uint16Array(data.length) : undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pixel = 0; pixel < bytes.length / sampleBytes; pixel++) {
    const sample = fitsSample(view, pixel * sampleBytes, bitpix);
    const value = (scale * (sample - minimum) + zero) / (maximum - minimum || 1);
    const bounded = Number.isNaN(value) ? 0 : Math.max(0, Math.min(1, value));
    // ImageMagick Q16-HDRI stores its scaled quantum in a float before export.
    const quantum = Math.fround(bounded * 65535);
    data.fill(Math.round(quantum / 257), pixel * 4, pixel * 4 + 3);
    data[pixel * 4 + 3] = 255;
    if (data16) { data16.fill(Math.round(quantum), pixel * 4, pixel * 4 + 3); data16[pixel * 4 + 3] = 65535; }
  }
  return { data, data16 };
}

export function decodeFitsImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  const header = readFitsHeader(bytes, options?.page), { metadata, offset, bitpix } = header, { width, height } = metadata;
  checkLimitInputPixels(width, height, options);
  const sampleBytes = Math.abs(bitpix) / 8;
  if (bitpix < 0 && header.minimum === 0 && header.maximum === 0) {
    header.minimum = Infinity; header.maximum = -Infinity;
    fitsExtrema(bytes.subarray(offset, offset + width * height * sampleBytes), bitpix, header);
  }
  const data = new Uint8Array(width * height * 4);
  let data16: Uint16Array | undefined;
  for (let y = 0; y < height; y++) {
    const start = offset + (height - 1 - y) * width * sampleBytes;
    const row = fitsPixels(bytes.subarray(start, start + width * sampleBytes), header);
    data.set(row.data, y * width * 4);
    if (row.data16) { data16 ??= new Uint16Array(data.length); data16.set(row.data16, y * width * 4); }
  }
  return { ...metadata, data, ...(data16 ? { data16 } : {}) };
}

export async function decodeFitsToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  const header = await readFitsFromSource(source, signal, options?.page), { metadata, offset, bitpix } = header, { width, height } = metadata;
  checkLimitInputPixels(width, height, options);
  const sampleBytes = Math.abs(bitpix) / 8, reader = new SourceBytes(source, signal, "FITS");
  if (bitpix < 0 && header.minimum === 0 && header.maximum === 0) {
    header.minimum = Infinity; header.maximum = -Infinity;
    for (let at = 0; at < width * height * sampleBytes; at += 4096) {
      await defaultRuntime.yieldTurn(signal);
      fitsExtrema(await reader.read(offset + at, Math.min(4096, width * height * sampleBytes - at)), bitpix, header);
    }
  }
  const position = storage.allocate(width * height * 4);
  const storedData16 = bitpix !== 8 || header.scale !== 1 || header.zero !== 0 ? { position: storage.allocate(width * height * 8), length: width * height * 4 } : undefined;
  // Bottom-up rows share aligned pages; both source and output fragments stay within 4 KiB.
  let remaining = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width;) {
    if (remaining === 0) { await defaultRuntime.yieldTurn(signal); remaining = 4096; }
    signal.throwIfAborted();
    const count = Math.min(storedData16 ? 512 : 1024, width - x, remaining);
    const bytes = await reader.read(offset + ((height - 1 - y) * width + x) * sampleBytes, count * sampleBytes);
    const pixels = fitsPixels(bytes, header), target = (y * width + x) * 4;
    await storage.write(position + target, pixels.data, { signal });
    if (storedData16) await storage.write(storedData16.position + target * 2, new Uint8Array(pixels.data16!.buffer), { signal });
    x += count; remaining -= count;
  }
  return { ...metadata, position, ...(storedData16 ? { storedData16 } : {}) };
}
