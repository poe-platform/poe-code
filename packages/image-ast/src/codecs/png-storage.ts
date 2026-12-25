import { PngPalette } from "./png-palette.js";
import { GifPalette } from "./gif-output-parts.js";
import {pngMetadataSteps} from "./png-metadata.js";
import {PNG_SIGNATURE, excludePngChunk, validPngTransparencyLength, pngCrc32, makeChunk, gammaChunk, chromaticityChunk, backgroundChunk, canvasChunk, iccChunk, pngIccCompatible, xmpChunk, textChunks, rawProfileChunks} from "./png-chunks.js";
import {buildExifApp1Segment} from "./exif.js";
import {createByteCodec, defaultRuntime} from "@poe-code/compression";
import {checkLimitInputPixels} from "../limits.js";
import type {RgbaImage, SharpInputOptions, ImageDelayReader} from "../ast.js";
import {isPngBytes, type encodePngImage} from "./png.js";
import {pngPasses, filterPngRow, RustPngRowDecoder, writePngPixels} from "safe-bash-byte-codec-engine";

/** Borrowed range bytes remain valid until the next read. The source stays caller-owned. */
export interface ImageByteSource {
  readonly size: number;
  read(position: number, length: number, options?: {readonly signal?: AbortSignal}): Promise<Uint8Array>;
}
/** Caller-owned scratch space; codecs never acquire a filesystem or close this storage. */
export interface ImageByteStorage extends Pick<ImageByteSource, "read"> {
  allocate(length: number): number;
  write(position: number, bytes: Uint8Array, options?: {readonly signal?: AbortSignal}): Promise<void>;
}
export interface StoredRgbaImage extends Omit<RgbaImage, "jpegSource" | "metaChannels" | "evaluateSamples" | "hueSamples" | "data" | "data16" | "dataFloat" | "pngIndices" | "netpbmPages" | "palmPages" | "miffPages" | "tiffPages" | "pdfPages" | "icoPages" | "psdLayers"> {
  readonly storedJpegSource?: { readonly position: number; readonly length: number; readonly pixelHash: string; readonly width: number; readonly height: number; readonly space: RgbaImage["space"] } | undefined;
  storedMetaChannels?: StoredRgbaImage[] | undefined;
  readonly storedHueSamples?: number;
  storedEvaluateSamples?: number | undefined;
  readonly storedNetpbmPages?: { readonly length: number; at(index: number): Promise<StoredRgbaImage> } | undefined;
  readonly storedPalmPages?: { readonly length: number; at(index: number): Promise<StoredRgbaImage> };
  readonly storedMiffPages?: { readonly length: number; at(index: number): Promise<StoredRgbaImage> };
  readonly storedIcoPages?: { readonly length: number; at(index: number): Promise<StoredRgbaImage> };
  readonly storedPsdLayers?: { readonly length: number; at(index: number): Promise<StoredRgbaImage> };
  readonly storedPdfPages?: { readonly length: number; at(index: number): Promise<StoredRgbaImage> };
  readonly storedTiffPages?: { readonly length: number; at(index: number): Promise<StoredRgbaImage> };
  readonly storedPngIndices?: { readonly position: number; readonly width: number; readonly height: number };
  readonly position: number;
  /** Normalized float samples retain their unclamped values in caller storage. */
  readonly storedDataFloat?: {readonly position:number;readonly length:number};
  /** Original high-depth raw samples retain the same lifetime as buffered data16. */
  readonly storedData16?: {readonly position:number;readonly length:number};
  /** Frame delays can remain in caller storage instead of an unbounded metadata array. */
  readonly storedDelay?: ImageDelayReader;
  readonly storedDisposal?: ImageDelayReader;
  readonly storedGifFrame?: { at(index: number): Promise<NonNullable<RgbaImage["gifFrames"]>[number]> };
}

async function range(source: ImageByteSource, position: number, length: number, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(length) || length < 0 || length > 4096 || position + length > source.size) throw new Error("Truncated PNG data");
  const bytes = await source.read(position, length, {signal});
  signal.throwIfAborted();
  if (!(bytes instanceof Uint8Array)) throw new TypeError("PNG source must return byte chunks");
  if (bytes.length !== length) throw new Error("Truncated PNG data");
  return new Uint8Array(bytes);
}
async function* chunks(source: ImageByteSource, signal: AbortSignal) {
  let work = 0;
  for (let position = 8; position + 8 <= source.size;) {
    if (++work % 64 === 0) await defaultRuntime.yieldTurn(signal);
    const header = await range(source, position, 8, signal);
    const length = new DataView(header.buffer).getUint32(0);
    const name = String.fromCharCode(...header.subarray(4));
    const start = position + 8;
    if (start + length + 4 > source.size) throw new Error("Truncated PNG chunk");
    yield {name, start, length, typeBytes: header.subarray(4)};
    if (name === "IEND") return;
    position = start + length + 4;
  }
}

/** Read original PNG metadata without decoding pixels or reading compressed payloads. */
export async function readPngMetadataFromSource(source:ImageByteSource,signal:AbortSignal) {
  signal.throwIfAborted();
  if(!Number.isSafeInteger(source.size)||source.size<0)throw new RangeError("Invalid image source size");
  const steps=pngMetadataSteps(source.size);let next=steps.next(),work=0;
  while(!next.done) {
    if(++work%64===0)await defaultRuntime.yieldTurn(signal);
    next=steps.next(await range(source,next.value.position,next.value.length,signal));
  }
  signal.throwIfAborted();return next.value;
}

async function* inflated(source: ImageByteSource, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const decoder = createByteCodec({direction: "decode", format: "zlib-or-gzip", chunkSize: 4096});
  try {
    for await (const chunk of chunks(source, signal)) {
      if (chunk.name !== "IDAT") continue;
      for (let offset = 0; offset < chunk.length; offset += 4096) {
        signal.throwIfAborted();
        const bytes = await range(source, chunk.start + offset, Math.min(4096, chunk.length - offset), signal);
        for (const decoded of decoder.push(bytes)) {signal.throwIfAborted(); yield decoded;}
        if (decoder.complete) return;
      }
    }
    for (const decoded of decoder.push(new Uint8Array(), true)) {signal.throwIfAborted(); yield decoded;}
  } finally {decoder.close();}
}

/** Decode using bounded ranges and caller backing, including scanlines wider than the cache. */
export async function decodePngToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: Pick<SharpInputOptions, "limitInputPixels" | "unlimited">): Promise<StoredRgbaImage> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(source.size) || source.size < 24 || !isPngBytes(await range(source, 0, 8, signal))) throw new Error("Invalid PNG header");
  let header: Uint8Array | undefined, palette: Uint8Array | undefined, transparency: Uint8Array | undefined;
  let hasIdat = false;
  for await (const chunk of chunks(source, signal)) {
    if (chunk.name === "IDAT") hasIdat = true;
    if ((chunk.typeBytes[0]! & 32) === 0 || chunk.name === "tRNS") {
      let crc = pngCrc32(chunk.typeBytes);
      for (let offset = 0; offset < chunk.length; offset += 4096) {
        crc = pngCrc32(await range(source, chunk.start + offset, Math.min(4096, chunk.length - offset), signal), crc);
        if (offset % (64 * 4096) === 0) await defaultRuntime.yieldTurn(signal);
      }
      const checksum = await range(source, chunk.start + chunk.length, 4, signal);
      if (crc !== new DataView(checksum.buffer).getUint32(0)) {
        if ((chunk.typeBytes[0]! & 32) === 0) throw new Error(`PNG ${chunk.name} CRC mismatch`);
        continue;
      }
    }
    if ((chunk.name.charCodeAt(0) & 32) === 0 && chunk.name !== "IHDR" && chunk.name !== "PLTE" && chunk.name !== "IDAT" && chunk.name !== "IEND") {
      throw new Error(`PNG unhandled critical chunk ${chunk.name}`);
    }
    if (chunk.name === "IHDR" && chunk.length >= 13) header = await range(source, chunk.start, 13, signal);
    else if (chunk.name === "PLTE") palette = await range(source, chunk.start, Math.min(chunk.length, 768), signal);
    else if (chunk.name === "tRNS" && !hasIdat && header && validPngTransparencyLength(header[9]!, chunk.length, palette?.length)) transparency ??= await range(source, chunk.start, chunk.length, signal);
  }
  if (!header) throw new Error("Invalid PNG header");
  const {size: ignoredSize, ...metadata} = await readPngMetadataFromSource(source, signal);
  const {width, height} = metadata, depth = header[8]!, color = header[9]!;
  if (width <= 0 || height <= 0 || !Number.isSafeInteger(width * height * 8)) throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  const allowedDepths: Record<number, readonly number[]> = {0: [1,2,4,8,16], 2: [8,16], 3: [1,2,4,8], 4: [8,16], 6: [8,16]};
  if (!allowedDepths[color]?.includes(depth) || header[10] !== 0 || header[11] !== 0 || header[12]! > 1) throw new Error("Unsupported PNG encoding");
  const samples = color === 6 ? 4 : color === 4 ? 2 : color === 2 ? 3 : 1;
  const bits = samples * depth, pixelBytes = Math.max(1, Math.ceil(bits / 8));
  let work = 0;
  const cooperate = async (bytes: number): Promise<void> => {
    signal.throwIfAborted();
    // Charge bounded byte work, not rows: narrow images must not pay a task per
    // handful of pixels. A byte budget also keeps periodic turns with a frozen clock.
    work += bytes;
    if (work >= 16384) {work = 0; await defaultRuntime.yieldTurn(signal);}
  };
  const readStorage = async (offset: number, length: number): Promise<Uint8Array> => {
    signal.throwIfAborted();
    const bytes = await storage.read(offset, length, {signal});
    signal.throwIfAborted();
    if (!(bytes instanceof Uint8Array)) throw new TypeError("PNG storage must return byte chunks");
    if (bytes.length !== length) throw new Error("Truncated PNG backing storage");
    return new Uint8Array(bytes);
  };
  checkLimitInputPixels(width,height,options);
  const position = storage.allocate(width * height * 4);
  const storedPngIndices = color === 3 ? { position: storage.allocate(width * height), width, height } : undefined;
  const storedData16 = depth === 16 ? { position: storage.allocate(width * height * 8), length: width * height * 4 } : undefined;
  const passes = pngPasses(width, height, !!metadata.isProgressive);
  const iterator = inflated(source, signal);
  let pending: Uint8Array = new Uint8Array();
  let used = 0;
  const take = async (length: number): Promise<Uint8Array> => {
    const output = new Uint8Array(length);
    for (let offset = 0; offset < length;) {
      signal.throwIfAborted();
      if (used === pending.length) {
        const next = await iterator.next();
        if (next.done) throw new Error("Truncated PNG image data");
        pending = next.value; used = 0;
      }
      const count = Math.min(length - offset, pending.length - used);
      output.set(pending.subarray(used, used + count), offset); used += count; offset += count;
    }
    return output;
  };
  try {
    for (const {x: x0, y: y0, dx, dy, width: w, height: h} of passes) {
      const rowBytes = Math.ceil(w * bits / 8), rawPosition = storage.allocate(rowBytes);
      for (let y = 0; y < h; y++) {
        const filter = (await take(1))[0]!;
        if (filter > 4) throw new Error(`Invalid PNG row filter: ${filter}`);
        const decoder = new RustPngRowDecoder(pixelBytes, filter);
        try {
          for (let offset = 0; offset < rowBytes; offset += 4096) {
            const count = Math.min(4096, rowBytes - offset), data = await take(count);
            const previous = y ? await readStorage(rawPosition + offset, count) : new Uint8Array(count);
            // The decoder retains left/upper-left history before this row chunk is overwritten.
            decoder.push(data, previous);
            await cooperate(count); await storage.write(rawPosition + offset, data, {signal});
          }
        } finally { decoder.close(); }
        const pixelWindow = storedData16 ? 64 : 128;
        for (let x = 0; x < w; x += pixelWindow) {
          const count = Math.min(pixelWindow, w - x);
          const data = await readStorage(rawPosition + x * bits / 8, Math.ceil(count * bits / 8));
          const target = position + ((y0 + y * dy) * width + x0 + x * dx) * 4;
          const output = dx === 1 ? new Uint8Array(count * 4) : await readStorage(target, ((count - 1) * dx + 1) * 4);
          const target16 = storedData16 ? storedData16.position + (target - position) * 2 : 0;
          const bytes16 = storedData16 ? dx === 1 ? new Uint8Array(output.length * 2) : await readStorage(target16, output.length * 2) : undefined;
          const output16 = bytes16 ? new Uint16Array(bytes16.buffer, bytes16.byteOffset, bytes16.byteLength / 2) : undefined;
          writePngPixels(data, output, depth, color, palette, transparency, output16, dx);
          let outputBytes = output.length + (bytes16?.length ?? 0);
          if (storedPngIndices) {
            const indexTarget = storedPngIndices.position + (target - position) / 4;
            const indices = dx === 1 ? new Uint8Array(count) : await readStorage(indexTarget, (count - 1) * dx + 1);
            for (let index = 0; index < count; index++) indices[index * dx] = (data[(index * depth) >>> 3]! >>> (8 - depth - index * depth % 8)) & ((1 << depth) - 1);
            outputBytes += indices.length;
            await storage.write(indexTarget, indices, {signal});
          }
          if (bytes16) await storage.write(target16, bytes16, {signal});
          await cooperate(outputBytes); await storage.write(target, output, {signal});
        }
      }
    }
    // Drain the bounded decoder so trailing corruption and truncation retain
    // codec diagnostics even after all expected pixels have been produced.
    let excess = used < pending.length;
    for await (const bytes of iterator) {
      signal.throwIfAborted();
      if (bytes.length) excess = true;
    }
    if (excess) metadata.decodeWarnings = [...(metadata.decodeWarnings ?? []), "IDAT: Too much image data"];
  } finally {await iterator.return(undefined);}
  return {...metadata, position, ...(storedPngIndices && palette ? { storedPngIndices, pngPalette: { bytes: palette, depth, ...(transparency ? { transparency } : {}) } } : {}), ...(storedData16 ? {storedData16} : {}), space: color === 0 && transparency ? "srgb" : metadata.space, channels: color === 0 && transparency ? 4 : metadata.channels};
}

export type StoredPngEncodeOptions = Omit<NonNullable<Parameters<typeof encodePngImage>[1]>, "consumeInput">;

/** Encode caller-backed pixels; pulling the generator provides output backpressure. */
export async function* encodePngFromStorage(image: StoredRgbaImage, storage: ImageByteStorage, signal: AbortSignal, options: StoredPngEncodeOptions = {}): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted();
  const {width, height, position} = image;
  if (!Number.isSafeInteger(width) || width <= 0 || width > 0xffffffff || !Number.isSafeInteger(height) || height <= 0 || height > 0xffffffff || !Number.isSafeInteger(width * height * 4) || !Number.isSafeInteger(position) || position < 0) throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  await defaultRuntime.yieldTurn(signal);
  let work = 0;
  const read = async (offset: number, length: number): Promise<Uint8Array> => {
    signal.throwIfAborted();
    // Carry byte work across rows and passes so tiny reads do not amplify task
    // overhead. The fixed budget preserves periodic turns with a frozen clock.
    work += length;
    if (work >= 16384) {work = 0; await defaultRuntime.yieldTurn(signal);}
    const bytes = await storage.read(offset, length, {signal});
    signal.throwIfAborted();
    if (!(bytes instanceof Uint8Array)) throw new TypeError("PNG storage must return byte chunks");
    if (bytes.length !== length) throw new Error("Truncated PNG backing storage");
    return new Uint8Array(bytes);
  };
  const defaultCoder = options.pngCoder === "png00" ? undefined : options.pngCoder;
  const defaultDepth = defaultCoder === "png48" || defaultCoder === "png64" ? 16 : defaultCoder ? 8 : undefined;
  // Explicit layouts override truecolor coders, except native's unsupported
  // gray-alpha and 16-bit indexed combinations, which retain the coder layout.
  const requestedColor = defaultCoder && (defaultCoder === "png8" || options.pngColorType === 4 || options.pngColorType === 3 && (options.pngBitDepth ?? defaultDepth) === 16) ? undefined : options.pngColorType;
  const coder = requestedColor === undefined ? defaultCoder : undefined;
  const palette = (coder === "png8" || requestedColor === 3) ? new GifPalette(undefined, requestedColor === 3) : undefined;
  const paletteSource16 = palette ? image.storedData16 : undefined;
  if (palette) {
    const sourceBytes = paletteSource16 ? 2 : 1;
    for (let offset = 0; offset < width * height * 4; offset += 4096 / sourceBytes) {
      const span = await read((paletteSource16?.position ?? position) + offset * sourceBytes, Math.min(4096, (width * height * 4 - offset) * sourceBytes));
      const samples = paletteSource16 ? new Uint16Array(span.buffer, span.byteOffset, span.length / 2) : span;
      if (requestedColor === 3) palette.addSourceColors(samples);
      const bytes = paletteSource16 ? Uint8Array.from(samples, value => Math.round(value / 257)) : span;
      for (let i = 0; i < bytes.length; i += 4) palette.add(bytes[i]!, bytes[i + 1]!, bytes[i + 2]!, bytes[i + 3]!);
    }
  }
  const pngPalette = palette?.finishPng(image.backgroundColor, requestedColor === 3);
  const minimumPaletteDepth = pngPalette ? pngPalette.bytes.length <= 6 ? 1 : pngPalette.bytes.length <= 12 ? 2 : pngPalette.bytes.length <= 48 ? 4 : 8 : 8;
  const requestedPaletteDepth = options.pngBitDepth ?? defaultDepth;
  const paletteDepth = requestedColor === 3
    ? requestedPaletteDepth === undefined ? minimumPaletteDepth : Math.max(minimumPaletteDepth, Math.min(8, requestedPaletteDepth))
    : 8;
  if (requestedColor === 3 && requestedPaletteDepth !== undefined && requestedPaletteDepth < minimumPaletteDepth) options.onPngBitDepthFallback?.();
  let alpha = Boolean(image.hasAlpha || image.channels === 4 || image.channels === 2);
  if (requestedColor === 0 || requestedColor === 2 || coder === "png24" || coder === "png48" || options.forceOpaque) alpha = false;
  else if (!alpha) {
    for (let offset = 0; offset < width * height * 4 && !alpha; offset += 4096) {
      const bytes = await read(position + offset, Math.min(4096, width * height * 4 - offset));
      for (let index = 3; index < bytes.length; index += 4) if (bytes[index]! < 255) {alpha = true; break;}
    }
  }
  if (requestedColor === 4 || requestedColor === 6 || coder === "png32" || coder === "png64") alpha = true;
  let gray = !coder && requestedColor !== 2 && requestedColor !== 3 && requestedColor !== 6 && (image.space === "b-w" || image.channels === 1 || image.channels === 2);
  if (requestedColor === 0 && !gray) {
    const source = image.storedData16;
    const sourceBytes = source ? 2 : 1;
    gray = true;
    for (let offset = 0; gray && offset < width * height * 4; offset += 4096 / sourceBytes) {
      const bytes = await read((source?.position ?? position) + offset * sourceBytes, Math.min(4096, (width * height * 4 - offset) * sourceBytes));
      const samples = source ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2) : bytes;
      for (let i = 0; gray && i < samples.length; i += 4) gray = samples[i] === samples[i + 1] && samples[i] === samples[i + 2];
    }
  }
  let bitDepth = options.pngBitDepth ?? (requestedColor === undefined ? undefined : defaultDepth);
  let packGrayBytes = false;
  if (!coder && !palette && bitDepth !== undefined && bitDepth < 8) {
    const source = image.storedData16;
    const sourceBytes = source ? 2 : 1;
    const step = (source ? 65535 : 255) / (2 ** bitDepth - 1);
    let compatible = gray && !alpha;
    // Automatic eight-bit output requires exact samples; forced grayscale
    // instead passes the original bytes through libpng-style packing.
    for (let offset = 0; compatible && (image.bitsPerSample ?? (source ? 16 : 8)) <= 8 && offset < width * height * 4; offset += 4096 / sourceBytes) {
      const bytes = await read((source?.position ?? position) + offset * sourceBytes, Math.min(4096, (width * height * 4 - offset) * sourceBytes));
      const samples = source ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2) : bytes;
      for (let i = 0; compatible && i < samples.length; i += 4) compatible = samples[i]! % step === 0;
    }
    packGrayBytes = !compatible && requestedColor === 0 && gray && !alpha;
    if (!compatible && !packGrayBytes) {
      options.onPngBitDepthFallback?.();
      bitDepth = requestedColor === 4 ? 8 : undefined;
    }
  }
  let sampleBytes = palette ? 1 : bitDepth ? Math.max(1, bitDepth / 8) : coder === "png48" || coder === "png64" || (!coder && image.storedData16 && (image.bitsPerSample ?? 16) > 8 && !(gray && !alpha && (image.depth === "uchar" || image.depth === "bit"))) ? 2 : 1;
  if (!coder && bitDepth === undefined && sampleBytes === 2 && image.storedData16) {
    let reducible = true;
    for (let offset = 0; reducible && offset < width * height * 4; offset += 2048) {
      const bytes = await read(image.storedData16.position + offset * 2, Math.min(4096, (width * height * 4 - offset) * 2));
      reducible = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2).every(value => value % 257 === 0);
      if (reducible && image.storedEvaluateSamples !== undefined) {
        const working = await read(image.storedEvaluateSamples + offset * 8, bytes.length * 4);
        reducible = new Float64Array(working.buffer).every((value, index) => index % 4 === 3 && !alpha || value >= 0 && value <= 255);
      }
    }
    if (reducible) sampleBytes = 1;
  }
  let grayKey: number | undefined;
  if (gray && alpha && !coder && requestedColor === undefined && options.pngBitDepth === undefined && !options.pngPreserveColormap && !excludePngChunk("tRNS", options.pngExcludeChunks)) {
    const source = sampleBytes === 2 ? image.storedData16 : undefined;
    const sourceBytes = source ? 2 : 1;
    const opaque = source ? 65535 : 255;
    const opaqueGrays = new Uint8Array((opaque + 1) / 8);
    let compatible = true;
    for (let offset = 0; compatible && offset < width * height * 4; offset += 4096 / sourceBytes) {
      const bytes = await read((source?.position ?? position) + offset * sourceBytes, Math.min(4096, (width * height * 4 - offset) * sourceBytes));
      const samples = source ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2) : bytes;
      for (let i = 0; compatible && i < samples.length; i += 4) {
        const value = samples[i]!;
        if (samples[i + 3] === opaque) {
          opaqueGrays[value >>> 3]! |= 1 << (value & 7);
          compatible = value !== grayKey;
        } else if (samples[i + 3] === 0) {
          grayKey ??= value;
          compatible = value === grayKey && (opaqueGrays[value >>> 3]! & (1 << (value & 7))) === 0;
        } else compatible = false;
      }
    }
    if (compatible && grayKey !== undefined) alpha = false;
    else grayKey = undefined;
  }
  const channels = gray ? alpha ? [0,3] : [0] : alpha ? [0,1,2,3] : [0,1,2];
  let exactPalette = options.palette && !options.forceOpaque && !options.pngCoder && bitDepth === undefined && requestedColor === undefined && !gray && sampleBytes === 1 ? new PngPalette() : undefined;
  if (options.pngPreserveColormap && !options.forceOpaque && image.pngPalette && !coder && requestedColor === undefined && !bitDepth && sampleBytes === 1) exactPalette = new PngPalette(image.pngPalette);
  for (let offset = 0; exactPalette && offset < width * height * 4; offset += 4096) {
    if (!exactPalette.add(await read(position + offset, Math.min(4096, width * height * 4 - offset)))) exactPalette = undefined;
  }
  let grayDepth = !coder && !palette && bitDepth !== undefined && bitDepth < 8 ? bitDepth : 8;
  if (gray && !alpha && !palette && !exactPalette && !coder && bitDepth === undefined && sampleBytes === 1) {
    grayDepth = 1;
    for (let offset = 0; offset < width * height * 4 && grayDepth < 8; offset += 4096) {
      const bytes = await read(position + offset, Math.min(4096, width * height * 4 - offset));
      for (let i = 0; i < bytes.length && grayDepth < 8; i += 4) {
        while (bytes[i]! % (255 / (2 ** grayDepth - 1)) !== 0) grayDepth *= 2;
      }
    }
  }
  const packedGray = grayDepth < 8;
  const quantize = requestedColor === 3 || !palette && (defaultCoder === "png24" && requestedColor !== 6 || coder === "png32" && sampleBytes === 1 || bitDepth === 8);
  const source16 = sampleBytes === 2 || quantize || paletteSource16 ? image.storedData16 : undefined;
  const sourceBytes = source16 ? 2 : 1;
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0,width); view.setUint32(4,height); header[8] = exactPalette?.depth ?? (palette ? paletteDepth : packedGray ? grayDepth : sampleBytes * 8); header[9] = exactPalette || palette ? 3 : gray ? alpha ? 4 : 0 : alpha ? 6 : 2;
  header[12] = options.pngInterlace ? 1 : 0;
  yield new Uint8Array(PNG_SIGNATURE);
  signal.throwIfAborted(); yield makeChunk("IHDR",header);
  if ((grayKey !== undefined || requestedColor === 0 || requestedColor === 2 || coder === "png24" || coder === "png48") && !options.forceOpaque && !excludePngChunk("tRNS", options.pngExcludeChunks)) {
    let transparency: Uint8Array | undefined;
    let found = false;
    // A rejected sub-byte grayscale request leaves the key in Q16 units.
    const keyScale = requestedColor === 0 && !gray && options.pngBitDepth !== undefined && options.pngBitDepth < 8 && sampleBytes === 1 ? 257 : 1;
    // Match the buffered writer without materializing caller-backed pixels.
    for (let offset = 0; offset < width * height * 4 && !found; offset += 4096 / sourceBytes) {
      const bytes = await read((source16?.position ?? position) + offset * sourceBytes, Math.min(4096, (width * height * 4 - offset) * sourceBytes));
      const samples16 = source16 ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2) : undefined;
      const samples = samples16 && sampleBytes === 1 ? Uint8Array.from(samples16, value => Math.round(value / 257)) : samples16 ?? bytes;
      for (let i = 0; i < samples.length; i += 4) {
        if (samples[i + 3]! === (source16 && sampleBytes === 2 ? 65535 : 255)) continue;
        transparency ??= new Uint8Array(gray ? 2 : 6);
        if (samples[i + 3]! !== 0) continue;
        const key = new DataView(transparency.buffer);
        for (let channel = 0; channel < (gray ? 1 : 3); channel++) key.setUint16(channel * 2, samples[i + channel]! * keyScale * (!source16 && sampleBytes === 2 ? 257 : packedGray ? (2 ** grayDepth - 1) / 255 : 1));
        found = true;
        break;
      }
    }
    if (sampleBytes === 1 && transparency?.some((value, index) => index % 2 === 0 && value !== 0)) {
      options.onPngWarning?.("tRNS chunk has out-of-range samples for bit_depth");
      options.onPngWarning?.("Ignoring attempt to write 16-bit tRNS chunk when bit_depth is 8");
    } else if (transparency) yield makeChunk("tRNS", transparency);
  }
  if (image.gamma !== undefined && !excludePngChunk("gAMA", options.pngExcludeChunks)) yield gammaChunk(image.gamma);
  if (image.chromaticity !== undefined && !excludePngChunk("cHRM", options.pngExcludeChunks)) yield chromaticityChunk(image.chromaticity);
  if (image.icc && !excludePngChunk("iCCP", options.pngExcludeChunks) && pngIccCompatible(image.icc, header[9]!, options.onPngWarning)) {
    const chunk = iccChunk(image.icc);
    for (let offset = 0; offset < chunk.length; offset += 4096) {signal.throwIfAborted(); yield chunk.subarray(offset, offset + 4096);}
  }
  if (exactPalette) { yield makeChunk("PLTE", exactPalette.bytes); if (exactPalette.transparency && !excludePngChunk("tRNS", options.pngExcludeChunks)) yield makeChunk("tRNS", exactPalette.transparency); }
  if (palette) { yield makeChunk("PLTE", pngPalette!.bytes); if (pngPalette!.transparency && !excludePngChunk("tRNS", options.pngExcludeChunks)) yield makeChunk("tRNS", pngPalette!.transparency); }
  if (image.backgroundColor !== undefined && !excludePngChunk("bKGD", options.pngExcludeChunks)) {
    const background = backgroundChunk(image.backgroundColor, header[8]!, header[9]!, exactPalette?.bytes ?? pngPalette?.bytes);
    if (background) yield background;
  }
  const density = options.density ?? image.density ?? 72;
  const resolution = options.density === undefined ? image.resolution : undefined;
  const scale = resolution?.unit === "inch" ? 1 / 0.0254 : resolution?.unit === "cm" ? 100 : 1;
  const physical = new Uint8Array(9), physicalView = new DataView(physical.buffer);
  // setUint32 truncates fractional pixels per meter, matching ImageMagick.
  physicalView.setUint32(0,resolution ? resolution.x * scale : density / 0.0254);
  // ImageMagick adds 0.5 before dividing the vertical inch resolution by 2.54.
  physicalView.setUint32(4,resolution && resolution.unit !== "inch" ? resolution.y * scale : (100 * (resolution?.y ?? density) + 0.5) / 2.54);
  physical[8] = resolution?.unit === "unknown" ? 0 : 1;
  if (!options.omitPngResolution && !excludePngChunk("pHYs", options.pngExcludeChunks) && (resolution !== undefined || options.density !== undefined)) {signal.throwIfAborted(); yield makeChunk("pHYs",physical);}
  if (!excludePngChunk("caNv", options.pngExcludeChunks) && image.virtualCanvas !== undefined && (image.virtualCanvas.width !== image.width || image.virtualCanvas.height !== image.height || image.virtualCanvas.x !== 0 || image.virtualCanvas.y !== 0)) {signal.throwIfAborted(); yield canvasChunk(image.virtualCanvas);}
  for (const chunk of textChunks(excludePngChunk("iTXt", options.pngExcludeChunks) ? undefined : image.properties)) {
    for (let offset = 0; offset < chunk.length; offset += 4096) {signal.throwIfAborted(); yield chunk.subarray(offset, offset + 4096);}
  }
  if (!excludePngChunk("zTXt", options.pngExcludeChunks)) for (const chunk of rawProfileChunks({ ...image, density, resolution })) {
    for (let offset = 0; offset < chunk.length; offset += 4096) {signal.throwIfAborted(); yield chunk.subarray(offset, offset + 4096);}
  }
  if (image.xmp && (options.pngKeepXmp || !excludePngChunk("iTXt", options.pngExcludeChunks))) {
    const chunk = xmpChunk(image.xmp, options.orientation ?? image.orientation);
    for (let offset = 0; offset < chunk.length; offset += 4096) {signal.throwIfAborted(); yield chunk.subarray(offset, offset + 4096);}
  }
  const orientation = options.orientation ?? image.orientation;
  if ((image.exif || (options.synthesizeExif !== false && orientation !== undefined)) && !excludePngChunk("eXIf", options.pngExcludeChunks)) {
    const chunk = makeChunk("eXIf",buildExifApp1Segment({ synthesizeExif: options?.synthesizeExif,exif:image.exif,width:image.width,height:image.height,orientation,density,resolution}).subarray(6));
    for (let offset = 0; offset < chunk.length; offset += 4096) {signal.throwIfAborted(); yield chunk.subarray(offset, offset + 4096);}
  }
  if (orientation !== undefined && !excludePngChunk("orNT", options.pngExcludeChunks)) {
    signal.throwIfAborted();
    yield makeChunk("orNT", Uint8Array.of(orientation));
  }
  const encoder = createByteCodec({direction:"encode",format:"zlib",chunkSize:4084,level:Math.max(0,Math.min(9,options.compressionLevel ?? 6))});
  try {
    const passes = pngPasses(width, height, !!options.pngInterlace);
    for (const {x: x0, y: y0, dx, dy, width: passWidth} of passes) {
      for (let y=y0;y<height;y+=dy) {
        signal.throwIfAborted();
        for (const bytes of encoder.push(Uint8Array.of(exactPalette || packedGray || paletteDepth < 8 ? 0 : 1))) {signal.throwIfAborted(); yield makeChunk("IDAT",bytes);}
        const previous = new Uint8Array(palette ? 1 : channels.length * sampleBytes);
        const chunkPixels = 1024 / sourceBytes / dx;
        for (let x=0;x<passWidth;x+=chunkPixels) {
          const count = Math.min(chunkPixels,passWidth-x);
          const span = await read((source16?.position ?? position) + (y * width + x0 + x * dx) * 4 * sourceBytes, ((count - 1) * dx + 1) * 4 * sourceBytes);
          let pixels = dx === 1 ? span : new Uint8Array(count * 4 * sourceBytes);
          if (dx !== 1) for (let i = 0; i < count; i++) pixels.set(span.subarray(i * dx * 4 * sourceBytes, (i * dx + 1) * 4 * sourceBytes), i * 4 * sourceBytes);
          if (paletteSource16 || packedGray && source16) pixels = Uint8Array.from(new Uint16Array(pixels.buffer, pixels.byteOffset, pixels.length / 2), value => Math.round(value / 257));
          if (exactPalette) {
            const original = image.storedPngIndices;
            const indexSpan = original && original.width === width && original.height === height ? await read(original.position + y * width + x0 + x * dx, (count - 1) * dx + 1) : undefined;
            const indices = indexSpan && dx !== 1 ? Uint8Array.from({length: count}, (_, i) => indexSpan[i * dx]!) : indexSpan;
            for (const bytes of encoder.push(exactPalette.pack(pixels, indices))) {signal.throwIfAborted(); yield makeChunk("IDAT", bytes);}
            continue;
          }
          if (packedGray) {
            const raw = new Uint8Array(Math.ceil(count * grayDepth / 8));
            for (let i = 0; i < count; i++) {
              const sample = pixels[i * 4]!;
              const value = packGrayBytes
                ? grayDepth === 1 ? Number(sample !== 0) : sample & (2 ** grayDepth - 1)
                : Math.round(sample * (2 ** grayDepth - 1) / 255);
              raw[(i * grayDepth) >> 3]! |= value << (8 - grayDepth - i * grayDepth % 8);
            }
            for (const bytes of encoder.push(raw)) {signal.throwIfAborted(); yield makeChunk("IDAT", bytes);}
            continue;
          }
          if (palette && paletteDepth < 8) {
            const raw = new Uint8Array(Math.ceil(count * paletteDepth / 8));
            for (let i = 0; i < count; i++) {
              const value = pngPalette!.indices[palette.index(pixels[i * 4]!, pixels[i * 4 + 1]!, pixels[i * 4 + 2]!, pixels[i * 4 + 3]!)]!;
              raw[(i * paletteDepth) >> 3]! |= value << (8 - paletteDepth - i * paletteDepth % 8);
            }
            for (const bytes of encoder.push(raw)) {signal.throwIfAborted(); yield makeChunk("IDAT", bytes);}
            continue;
          }
          const samples16 = source16 && !palette ? new Uint16Array(pixels.buffer, pixels.byteOffset, pixels.length / 2) : undefined;
          const raw = new Uint8Array((count + 1) * previous.length);
          raw.set(previous);
          if (palette) {
            for (let index = 0; index < count; index++) {
              const value = pngPalette!.indices[palette.index(pixels[index * 4]!, pixels[index * 4 + 1]!, pixels[index * 4 + 2]!, pixels[index * 4 + 3]!)]!;
              raw[index + 1] = value;
            }
          } else
          for(let index=0;index<count;index++) for(let channel=0;channel<channels.length;channel++) {
            const sample = (samples16 ?? pixels)[index*4+channels[channel]!]!;
            const value = samples16 && quantize ? Math.round(sample / 257) * (sampleBytes === 2 ? 257 : 1) : sample * (!samples16 && sampleBytes === 2 ? 257 : 1);
            for (let byte=0;byte<sampleBytes;byte++) {
              const offset = channel * sampleBytes + byte;
              const part = (value >>> ((sampleBytes - byte - 1) * 8)) & 255;
              raw[(index + 1) * previous.length + offset] = part;
            }
          }
          previous.set(raw.subarray(raw.length - previous.length));
          filterPngRow(raw, new Uint8Array(), previous.length, 1);
          for (const bytes of encoder.push(raw.subarray(previous.length))) {signal.throwIfAborted(); yield makeChunk("IDAT",bytes);}
        }
      }
    }
    for(const bytes of encoder.push(new Uint8Array(),true)) {signal.throwIfAborted(); yield makeChunk("IDAT",bytes);}
  } finally {encoder.close();}
  signal.throwIfAborted(); yield makeChunk("IEND",new Uint8Array());
}
