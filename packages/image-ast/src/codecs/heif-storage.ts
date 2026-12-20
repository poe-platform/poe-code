import { createHeifCodec, checkHeifResult, allocateHeifInput, finishHeifEncoding } from "./heif-codec.js";
import { readHeifCleanAperture } from "./heif-aperture.js";
import { createByteCodec, defaultRuntime, ByteCodecError } from "@poe-code/compression";
import type { ImageMetadata, OutputEncodeOptions, SharpInputOptions } from "../ast.js";
import { checkLimitInputPixels } from "../limits.js";
import { SourceBytes } from "./storage-source.js";
import { heifMiniMetadataSteps } from "./heif-mini.js";
import { heifMetadataItemSteps } from "./heif-metadata-items.js";
import { composeHeifOrientation } from "./heif-orientation.js";
import {
  type ImageByteSource,
  type ImageByteStorage,
  type StoredRgbaImage
} from "./png-storage.js";

import {detectHeifFormatFromSource} from "./heif-format.js";

const windowSize = 4096;
interface Box {
  start: number;
  end: number;
  type: string;
}

/** Fixed-size pages and association-bounded lookups avoid retaining attacker-sized box tables. */
class HeifSource {
  private readonly bytes: SourceBytes;
  constructor(
    readonly source: ImageByteSource,
    readonly signal: AbortSignal
  ) {
    this.bytes = new SourceBytes(source, signal, "HEIF");
  }
  async uint(position: number, size: number): Promise<number> {
    let result = 0;
    for (let i = 0; i < size; i++) {
      const byte = await this.bytes.at(position + i);
      if (byte === undefined) throw new Error("Truncated HEIF source");
      result = result * 256 + byte;
    }
    return result;
  }
  async ascii(position: number, length: number): Promise<string> {
    let result = "";
    for (let i = 0; i < length; i++)
      result += String.fromCharCode(await this.uint(position + i, 1));
    return result;
  }
  async range(position: number, length: number): Promise<Uint8Array> {
    this.signal.throwIfAborted();
    if (length > windowSize || position < 0 || position + length > this.source.size)
      throw new Error("Truncated HEIF source");
    const bytes = await this.source.read(position, length, { signal: this.signal });
    this.signal.throwIfAborted();
    if (!(bytes instanceof Uint8Array) || bytes.length !== length)
      throw new Error("Truncated HEIF source");
    return bytes.slice();
  }
  async *boxes(start: number, end: number): AsyncGenerator<Box> {
    for (let p = start; p + 8 <= end; ) {
      const size = await this.uint(p, 4),
        type = await this.ascii(p + 4, 4),
        next = size === 0 ? end : p + size;
      if (next > end || next < p + 8) break;
      yield { start: p, end: next, type };
      p = next;
    }
  }
  async *meta(): AsyncGenerator<Box> {
    for await (const box of this.boxes(0, this.source.size))
      if (box.type === "meta") yield* this.boxes(box.start + 12, box.end);
  }
  async *properties(): AsyncGenerator<Box> {
    for await (const box of this.meta())
      if (box.type === "iprp")
        for await (const group of this.boxes(box.start + 8, box.end))
          if (group.type === "ipco") yield* this.boxes(group.start + 8, group.end);
  }
  async associations(primary: number | undefined): Promise<number[] | undefined> {
    if (primary === undefined) return undefined;
    let result: number[] | undefined;
    for await (const box of this.meta())
      if (box.type === "iprp")
        for await (const group of this.boxes(box.start + 8, box.end))
          if (group.type === "ipma" && group.end - group.start >= 16) {
            const version = await this.uint(group.start + 8, 1),
              wide = ((await this.uint(group.start + 9, 3)) & 1) !== 0,
              count = await this.uint(group.start + 12, 4);
            let p = group.start + 16;
            for (let i = 0; i < count && p < group.end; i++) {
              const id = await this.uint(p, version < 1 ? 2 : 4);
              p += version < 1 ? 2 : 4;
              if (p >= group.end) break;
              const n = await this.uint(p++, 1);
              const indices: number[] = [];
              for (let j = 0; j < n && p < group.end; j++) {
                const value = (await this.uint(p, wide ? 2 : 1)) & (wide ? 0x7fff : 0x7f);
                p += wide ? 2 : 1;
                indices.push(value);
              }
              if (id === primary) result = indices;
            }
          }
    return result;
  }
  async *selectedProperties(indices: number[] | undefined): AsyncGenerator<Box> {
    // The on-wire association count is one byte, so at most 255 indices are retained.
    if (indices === undefined) {
      yield* this.properties();
      return;
    }
    const pending = new Set(indices);
    pending.delete(0);
    if (pending.size === 0) return;
    const selected = new Map<number, Box>();
    let index = 0;
    for await (const box of this.properties()) {
      if (pending.delete(++index)) selected.set(index, box);
      if (pending.size === 0) break;
    }
    // Transform order and repeated associations matter; only box spans are retained.
    for (const index of indices) {
      this.signal.throwIfAborted();
      const box = selected.get(index);
      if (box) yield box;
    }
  }
}

/** Dimensions describe stored pixels; orientation composes the primary item's irot/imir properties. */
export async function readHeifMetadataFromSource(
  source: ImageByteSource,
  signal: AbortSignal
): Promise<ImageMetadata> {
  const reader = new HeifSource(source, signal),
    format = await detectHeifFormatFromSource(source,signal);
  if (!format) throw new Error("Invalid HEIF/HEIC/AVIF header");
  const miniSteps = heifMiniMetadataSteps(source.size, format);
  let mini = miniSteps.next();
  while (!mini.done) mini = miniSteps.next(await reader.range(mini.value.position, mini.value.length));
  if (mini.value) return mini.value;
  let primary: number | undefined,
    compression: "hevc" | "av1" = format === "avif" ? "av1" : "hevc";
  for await (const box of reader.meta())
    if (box.type === "pitm" && box.end - box.start >= 14)
      primary = await reader.uint(
        box.start + 12,
        (await reader.uint(box.start + 8, 1)) === 0 ? 2 : 4
      );
  let width = 0,
    height = 0,
    fallbackWidth = 0,
    fallbackHeight = 0,
    channels: 1 | 2 | 3 | 4 = 3,
    depth: "uchar" | "ushort" = "uchar",
    hasAlpha = false,
    anyAlpha = false,
    orientation: number | undefined;
  let icc: Uint8Array | undefined;
  let bitsPerSample: number | undefined;
  let aperture: Uint8Array | undefined;
  let properties: Record<string, string> | undefined;
  const primaryAssociations = await reader.associations(primary);
  for await (const box of reader.properties()) {
    const size = box.end - box.start;
    if (box.type === "ispe" && size >= 20) {
      const w = await reader.uint(box.start + 12, 4),
        h = await reader.uint(box.start + 16, 4);
      if (w * h > fallbackWidth * fallbackHeight) {
        fallbackWidth = w;
        fallbackHeight = h;
      }
    } else if (box.type === "auxC" && size > 12) {
      let tail = "";
      for (let p = box.start + 12; p < box.end; p++) {
        tail = (tail + (await reader.ascii(p, 1))).slice(-7);
        if (tail.includes("alpha") || tail.includes("auxid:1")) anyAlpha = true;
      }
    } else if (box.type === "av1C") compression = "av1";
    else if (box.type === "hvcC") compression = "hevc";
  }
  for await (const box of reader.selectedProperties(primaryAssociations)) {
    const size = box.end - box.start;
    if (box.type === "ispe" && size >= 20) {
      const w = await reader.uint(box.start + 12, 4),
        h = await reader.uint(box.start + 16, 4);
      if (w && h && w * h >= width * height) {
        width = w;
        height = h;
      }
    } else if (box.type === "clap" && size >= 40 && primaryAssociations !== undefined) {
      aperture = await reader.range(box.start + 8, 32);
    } else if (box.type === "colr" && size > 12 && primaryAssociations !== undefined &&
      ["prof", "rICC"].includes(await reader.ascii(box.start + 8, 4))) {
      icc = new Uint8Array(size - 12);
      for (let offset = 0; offset < icc.length; offset += windowSize)
        icc.set(await reader.range(box.start + 12 + offset, Math.min(windowSize, icc.length - offset)), offset);
    } else if (box.type === "colr" && size >= 19 && primaryAssociations !== undefined &&
      await reader.ascii(box.start + 8, 4) === "nclx") {
      (properties ??= {})["heic:cicp"] = `${await reader.uint(box.start + 12, 2)}/${await reader.uint(box.start + 14, 2)}/${await reader.uint(box.start + 16, 2)}/${(await reader.uint(box.start + 18, 1)) >>> 7}`;
    } else if (box.type === "clli" && size >= 12 && primaryAssociations !== undefined) {
      (properties ??= {})["heic:clli"] = `${await reader.uint(box.start + 8, 2)},${await reader.uint(box.start + 10, 2)}`;
    } else if (box.type === "pixi" && size >= 14) {
      const n = await reader.uint(box.start + 12, 1);
      channels = n >= 4 ? 4 : n === 3 ? 3 : n === 2 ? 2 : 1;
      bitsPerSample = await reader.uint(box.start + 13, 1);
      depth = bitsPerSample > 8 ? "ushort" : "uchar";
      if (channels === 4 || channels === 2) hasAlpha = true;
    } else if ((box.type === "irot" || box.type === "imir") && size >= 9) {
      orientation = composeHeifOrientation(orientation, box.type, await reader.uint(box.start + 8, 1));
    } else if (box.type === "auxC" && size > 12) {
      let tail = "",
        alpha = false;
      for (let p = box.start + 12; p < box.end; p++) {
        tail = (tail + (await reader.ascii(p, 1))).slice(-7);
        if (tail.includes("alpha") || tail.includes("auxid:1")) alpha = true;
      }
      if (alpha) {
        anyAlpha = true;
        hasAlpha = true;
        if (channels === 3) channels = 4;
      }
    } else if (box.type === "av1C") compression = "av1";
    else if (box.type === "hvcC") compression = "hevc";
  }
  if (!hasAlpha && anyAlpha) {
    hasAlpha = true;
    if (channels === 3) channels = 4;
  }
  if (!width || !height) {
    width = fallbackWidth;
    height = fallbackHeight;
  }
  const steps = heifMetadataItemSteps(source.size);
  let next = steps.next();
  while (!next.done)
    next = steps.next(await reader.range(next.value.position, next.value.length));
  const { exif, xmp, density = 72 } = next.value;
  orientation ??= next.value.orientation;
  compression = next.value.compression ?? compression;
  if (width <= 0 || height <= 0) {
    width = 1;
    height = 1;
  }
  const heifCleanAperture = aperture && readHeifCleanAperture(aperture, width, height);
  return {
    format,
    width,
    height,
    channels,
    space: channels < 3 ? "b-w" : "srgb",
    depth,
    ...(bitsPerSample === undefined ? {} : { bitsPerSample }),
    density,
    hasAlpha,
    compression,
    pages: 1,
    pagePrimary: 0,
    size: source.size,
    ...(heifCleanAperture === undefined ? {} : { heifCleanAperture }),
    ...(icc === undefined ? {} : { icc }),
    ...(properties === undefined ? {} : { properties }),
    ...(exif === undefined ? {} : { exif }),
    ...(xmp === undefined ? {} : { xmp }),
    ...(orientation === undefined ? {} : { orientation })
  };
}

export async function decodeHeifToStorage(
  source: ImageByteSource,
  storage: ImageByteStorage,
  signal: AbortSignal,
  options?: SharpInputOptions
): Promise<StoredRgbaImage> {
  const meta = await readHeifMetadataFromSource(source, signal),
    length = meta.width * meta.height * 4;
  if (!Number.isSafeInteger(length)) throw new RangeError("Invalid HEIF dimensions");
  checkLimitInputPixels(meta.width, meta.height, options);
  const reader = new HeifSource(source, signal);
  let compressedStart = -1;
  for await (const box of reader.boxes(0, source.size)) {
    if (box.type === "mdat" && box.end >= box.start + 16 && await reader.ascii(box.start + 8, 8) === "POEHEIF1") {
      compressedStart = box.start + 16;
      break;
    }
  }
  const { size: ignored, ...raster } = meta;
  if (compressedStart >= 0) {
    const position = storage.allocate(length);
    if (!Number.isSafeInteger(position) || position < 0) throw new RangeError("Invalid HEIF backing allocation");
    const codec = createByteCodec({ direction: "decode", format: "zlib", chunkSize: windowSize });
    let written = 0,
      valid = false;
    try {
      for (let p = compressedStart; p < source.size && !codec.complete; p += windowSize) {
        const chunk = await reader.range(p, Math.min(windowSize, source.size - p));
        for (const out of codec.push(chunk, p + chunk.length === source.size)) {
          signal.throwIfAborted();
          const used = Math.min(out.length, length - written);
          if (used > 0) {
            await storage.write(position + written, out.subarray(0, used), { signal });
            written += used;
          }
          await defaultRuntime.yieldTurn(signal);
        }
      }
      valid = codec.complete && written === length;
    } catch (error) {
      if (!(error instanceof ByteCodecError)) throw error;
    } finally {
      codec.close();
    }
    if (valid) return { ...raster, position };
  }
  const codec = createHeifCodec(meta.width, meta.height);
  let input = 0;
  try {
    input = allocateHeifInput(codec, source.size);
    for (let offset = 0; offset < source.size; offset += windowSize) {
      codec.HEAPU8.set(await reader.range(offset, Math.min(windowSize, source.size - offset)), input + offset);
      if (offset % 65536 === 0) await defaultRuntime.yieldTurn(signal);
    }
    signal.throwIfAborted();
    checkHeifResult(codec, codec._codec_decode(input, source.size));
    const width = codec._codec_width(), height = codec._codec_height(),
      pixels = codec._codec_pixels(), stride = codec._codec_stride();
    checkLimitInputPixels(width, height, options);
    const target = storage.allocate(width * height * 4);
    if (!Number.isSafeInteger(target) || target < 0) throw new RangeError("Invalid HEIF backing allocation");
    const storedData16 = codec._codec_depth() > 8
      ? { position: storage.allocate(width * height * 8), length: width * height * 4 } : undefined;
    if (storedData16 && (!Number.isSafeInteger(storedData16.position) || storedData16.position < 0))
      throw new RangeError("Invalid HEIF backing allocation");
    const sampleBytes = storedData16 ? 2 : 1, chunkSamples = windowSize / sampleBytes;
    for (let row = 0; row < height; row++) {
      for (let offset = 0; offset < width * 4; offset += chunkSamples) {
        signal.throwIfAborted();
        const start = pixels + row * stride + offset * sampleBytes,
          count = Math.min(chunkSamples, width * 4 - offset), targetOffset = row * width * 4 + offset,
          bytes = codec.HEAPU8.subarray(start, start + count * sampleBytes);
        if (storedData16) {
          const samples = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), data = new Uint8Array(count);
          for (let sample = 0; sample < count; sample++) data[sample] = Math.round(samples.getUint16(sample * 2, true) / 257);
          await storage.write(storedData16.position + targetOffset * 2, bytes, { signal });
          await storage.write(target + targetOffset, data, { signal });
        } else await storage.write(target + targetOffset, bytes, { signal });
      }
      await defaultRuntime.yieldTurn(signal);
    }
    return { ...raster, width, height, position: target, ...(storedData16 ? { storedData16 } : {}),
      ...(codec._codec_oriented() ? { orientation: 1 } : {}), depth: storedData16 ? "ushort" : "uchar" };
  } finally {
    codec._codec_close();
    if (input) codec._free(input);
  }
}

export async function* encodeHeifFromStorage(
  image: StoredRgbaImage,
  storage: ImageByteStorage,
  signal: AbortSignal,
  options: OutputEncodeOptions = {}
): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted();
  const codec = createHeifCodec(image.width, image.height);
  try {
    const monochrome = image.channels === 1 && !image.hasAlpha &&
      (options.compression ?? (options.format === "avif" ? "av1" : "hevc")) === "av1";
    const step = monochrome ? 4 : 1;
    checkHeifResult(codec, codec._codec_create(image.width, image.height, image.bitsPerSample ?? (image.depth === "ushort" ? 16 : 8), Number(monochrome)));
    const pixels = codec._codec_pixels(), stride = codec._codec_stride();
    const depth = codec._codec_depth(), source16 = depth > 8 ? image.storedData16 : undefined;
    const sampleBytes = depth > 8 ? 2 : 1, sourceBytes = source16 ? 2 : 1, chunkSamples = windowSize / sampleBytes;
    for (let row = 0; row < image.height; row++) {
      for (let offset = 0; offset < image.width * 4; offset += chunkSamples) {
        signal.throwIfAborted();
        const count = Math.min(chunkSamples, image.width * 4 - offset),
          bytes = await storage.read((source16?.position ?? image.position) + (row * image.width * 4 + offset) * sourceBytes, count * sourceBytes, { signal });
        if (bytes.length !== count * sourceBytes) throw new Error("Truncated HEIF pixel storage");
        const target = pixels + row * stride + offset / step * sampleBytes;
        if (depth > 8) {
          const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
            samples = new DataView(codec.HEAPU8.buffer, target, count / step * 2);
          for (let sample = 0; sample < count; sample += step)
            samples.setUint16(sample / step * 2, (source16 ? source.getUint16(sample * 2, true) : bytes[sample]! * 257) >>> (16 - depth), true);
        } else if (monochrome) {
          for (let sample = 0; sample < count; sample += 4) codec.HEAPU8[target + sample / 4] = bytes[sample]!;
        } else codec.HEAPU8.set(bytes, target);
      }
      await defaultRuntime.yieldTurn(signal);
    }
    signal.throwIfAborted();
    finishHeifEncoding(codec, image, options);
    const start = codec._codec_output(), length = codec._codec_output_size();
    for (let offset = 0; offset < length; offset += windowSize) {
      signal.throwIfAborted();
      yield codec.HEAPU8.slice(start + offset, start + Math.min(offset + windowSize, length));
      await defaultRuntime.yieldTurn(signal);
    }
  } finally { codec._codec_close(); }
}
