import { webpFrameBounds, webpFramePixels, type WebpRectangle } from "./webp-animation-bounds.js";
import { losslessAnalysis, losslessTokens } from "./webp-lossless.js";
import { decode as decodeLossyWebp } from "@stacksjs/ts-webp";
import { assembleLossyWebp, encodeLossyWebp } from "./webp-lossy.js";
import { webpFrameSteps } from "./webp-frame.js";
import {webpMetadataSteps} from "./webp-metadata.js";
import {decodeWebpLossless} from "./webp-decode-kernel.js";
import { transformBytes } from "@poe-code/compression";
import type { ImageMetadata, RgbaImage } from "../ast.js";
import { buildExifApp1Segment } from "./exif.js";

export {isWebpBytes} from "./webp-metadata.js";

export function readWebpMetadata(bytes:Uint8Array):ImageMetadata {
  const steps=webpMetadataSteps(bytes.length);let next=steps.next();
  while(!next.done)next=steps.next(bytes.subarray(next.value.position,next.value.position+next.value.length));
  return next.value;
}

export function createWebpEncoder(
  img: Pick<RgbaImage, "width" | "height" | "density" | "orientation" | "icc" | "xmp" | "exif" | "resolution">,
  hasAlpha: boolean,
  options: {
    readonly pageHeight?: number;
    readonly delay?: number | readonly number[];
    readonly loop?: number;
    readonly quality?: number;
    readonly effort?: number;
    readonly lossless?: boolean;
    readonly webpExact?: boolean;
    readonly webpNearLossless?: number;
    readonly alphaCompression?: 0 | 1;
    readonly alphaQuality?: number;
  readonly filterSharpness?: number;
  readonly filterType?: 0 | 1;
  readonly partitionLimit?: number;
  readonly segments?: number;
  readonly filterStrength?: number;
  readonly preprocessing?: number;
  readonly lowMemory?: boolean;
  readonly smartSubsample?: boolean;
    readonly synthesizeExif?: boolean;
    readonly density?: number;
    readonly orientation?: number;
  } | undefined,
  analysis: ReturnType<ReturnType<typeof losslessAnalysis>["finish"]>
) {
  const { width, height } = img;
  const numPixels = width * height;
  if (
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    width > 16384 ||
    !Number.isSafeInteger(height) ||
    height <= 0 ||
    height > 16384 ||
    !Number.isSafeInteger(numPixels)
  )
    throw new RangeError("Invalid WebP dimensions");
  const vp8lBuf = new Uint8Array(4096);
  vp8lBuf[0] = 0x2f;
  const wMinus1 = (width - 1) & 0x3fff;
  const hMinus1 = (height - 1) & 0x3fff;
  const alphaBit = hasAlpha ? 1 : 0;
  const bits = (wMinus1 | (hMinus1 << 14) | (alphaBit << 28)) >>> 0;
  vp8lBuf[1] = bits & 0xff;
  vp8lBuf[2] = (bits >>> 8) & 0xff;
  vp8lBuf[3] = (bits >>> 16) & 0xff;
  vp8lBuf[4] = (bits >>> 24) & 0xff;

  let bitPos = 40; // start at byte 5
  const writeBits = (val: number, count: number) => {
    for (let i = 0; i < count; i++) {
      if ((val >>> i) & 1) {
        vp8lBuf[bitPos >>> 3]! |= 1 << (bitPos & 7);
      }
      bitPos++;
    }
  };
  analysis.header(writeBits);
  const tokenize = losslessTokens(width, options?.effort ?? 4, options?.webpExact !== false);
  const vp8lChunkLen = analysis.length,
    vp8lPaddedLen = vp8lChunkLen + (vp8lChunkLen & 1);
  const effDensity = options?.density ?? img.density,
    effOrientation = options?.orientation ?? img.orientation;
  const needExif = img.exif !== undefined || (options?.synthesizeExif !== false && (
    (effDensity !== undefined && effDensity !== 72) ||
    (effOrientation !== undefined && effOrientation !== 1)));
  const exifPayload = needExif
    ? buildExifApp1Segment({ synthesizeExif: options?.synthesizeExif,
        exif: img.exif, width: img.width, height: img.height,
        resolution: img.resolution,
        density: effDensity ?? 72,
        orientation: effOrientation
      }).subarray(6)
    : new Uint8Array();
  const exifPaddedLen = exifPayload.length + (exifPayload.length & 1),
    vp8xLen = needExif || img.icc || img.xmp ? 18 : 0;
  const xmpLength = img.xmp ? 8 + img.xmp.length + (img.xmp.length & 1) : 0;
  const iccLength = img.icc ? 8 + img.icc.length + (img.icc.length & 1) : 0;
  const totalSize = 20 + vp8xLen + iccLength + xmpLength + vp8lPaddedLen + (needExif ? 8 + exifPaddedLen : 0);
  if (totalSize - 8 > 0xffffffff) throw new RangeError("WebP exceeds RIFF size range");
  const drain = () => {
    const length = Math.floor(bitPos / 8),
      result = vp8lBuf.slice(0, length),
      remaining = vp8lBuf[length]!;
    vp8lBuf.fill(0);
    vp8lBuf[0] = remaining;
    bitPos %= 8;
    return result;
  };
  const prefix = drain(),
    header = new Uint8Array(20 + vp8xLen + iccLength + prefix.length),
    view = new DataView(header.buffer);
  header.set([82, 73, 70, 70], 0);
  view.setUint32(4, totalSize - 8, true);
  header.set([87, 69, 66, 80], 8);
  if (vp8xLen) {
    header.set([86, 80, 56, 88], 12);
    view.setUint32(16, 10, true);
    header[20] = (hasAlpha ? 16 : 0) | (needExif ? 8 : 0) | (img.icc ? 32 : 0) | (img.xmp ? 4 : 0);
    const w = width - 1,
      h = height - 1;
    header.set(
      [w & 255, (w >>> 8) & 255, (w >>> 16) & 255, h & 255, (h >>> 8) & 255, (h >>> 16) & 255],
      24
    );
  }
  if (img.icc) {
    header.set([73, 67, 67, 80], 30);
    view.setUint32(34, img.icc.length, true);
    header.set(img.icc, 38);
  }
  const at = 12 + vp8xLen + iccLength;
  header.set([86, 80, 56, 76], at);
  view.setUint32(at + 4, vp8lChunkLen, true);
  header.set(prefix, at + 8);
  let written = 0,
    finished = false;
  return {
    header,
    pixels(data: Uint8Array) {
      if (
        finished ||
        data.length % 4 !== 0 ||
        data.length > 2044 ||
        written + data.length / 4 > numPixels
      )
        throw new RangeError("Invalid WebP pixel chunk");
      analysis.tokens(data, tokenize, writeBits);
      written += data.length / 4;
      return drain();
    },
    finish() {
      if (finished || written !== numPixels) throw new Error("Incomplete WebP pixels");
      finished = true;
      const tailLength = (bitPos ? 1 : 0) + (vp8lChunkLen & 1),
        tail = new Uint8Array(tailLength + (needExif ? 8 + exifPaddedLen : 0) + xmpLength);
      if (bitPos) tail[0] = vp8lBuf[0]!;
      if (needExif) {
        tail.set([69, 88, 73, 70], tailLength);
        new DataView(tail.buffer).setUint32(tailLength + 4, exifPayload.length, true);
        tail.set(exifPayload, tailLength + 8);
      }
      if (img.xmp) {
        const at = tail.length - xmpLength;
        tail.set([88, 77, 80, 32], at);
        new DataView(tail.buffer).setUint32(at + 4, img.xmp.length, true);
        tail.set(img.xmp, at + 8);
      }
      return tail;
    }
  };
}

/** Bounded replacement frames clear their rectangle before the next display. */
export function createWebpAnimation(
  image: Pick<RgbaImage, "width" | "height" | "pageHeight" | "loop" | "density" | "orientation" | "icc" | "xmp" | "exif" | "resolution">,
  hasAlpha: boolean,
  options: Parameters<typeof createWebpEncoder>[2],
  frameBytes: number
) {
  const height = options?.pageHeight ?? image.pageHeight ?? image.height;
  if (!Number.isSafeInteger(height) || height <= 0 || image.height % height !== 0)
    throw new RangeError("Invalid WebP page height");
  const pages = image.height / height;
  if (pages === 1) return undefined;
  if ((options?.loop ?? image.loop ?? 0) < 0) throw new RangeError("Invalid WebP loop count");

  const density = options?.density ?? image.density ?? 72;
  const orientation = options?.orientation ?? image.orientation ?? 1;
  const exif = image.exif !== undefined || (options?.synthesizeExif !== false && (density !== 72 || orientation !== 1))
    ? buildExifApp1Segment({ synthesizeExif: options?.synthesizeExif, exif: image.exif, width: image.width, height: image.height, resolution: image.resolution, density, orientation: options?.orientation ?? image.orientation }).subarray(6) : new Uint8Array();
  const exifLength = exif.length ? 8 + exif.length + (exif.length & 1) : 0;
  const xmpLength = image.xmp ? 8 + image.xmp.length + (image.xmp.length & 1) : 0;
  const tail = new Uint8Array(exifLength + xmpLength);
  if (exif.length) {
    tail.set([69, 88, 73, 70]);
    new DataView(tail.buffer).setUint32(4, exif.length, true);
    tail.set(exif, 8);
  }
  if (image.xmp) {
    tail.set([88, 77, 80, 32], exifLength);
    new DataView(tail.buffer).setUint32(exifLength + 4, image.xmp.length, true);
    tail.set(image.xmp, exifLength + 8);
  }
  const iccLength = image.icc ? 8 + image.icc.length + (image.icc.length & 1) : 0;
  const size = 44 + iccLength + pages * 24 + frameBytes + tail.length;
  if (!Number.isSafeInteger(size) || size - 8 > 0xffffffff)
    throw new RangeError("WebP exceeds RIFF size range");
  const header = new Uint8Array(44 + iccLength), view = new DataView(header.buffer);
  header.set([82, 73, 70, 70]); view.setUint32(4, size - 8, true);
  header.set([87, 69, 66, 80, 86, 80, 56, 88], 8); view.setUint32(16, 10, true);
  header[20] = 2 | (hasAlpha ? 16 : 0) | (exif.length ? 8 : 0) | (image.icc ? 32 : 0) | (image.xmp ? 4 : 0);
  const widthMinusOne = image.width - 1, heightMinusOne = height - 1;
  header.set([widthMinusOne & 255, widthMinusOne >>> 8, 0, heightMinusOne & 255, heightMinusOne >>> 8, 0], 24);
  if (image.icc) {
    header.set([73, 67, 67, 80], 30);
    view.setUint32(34, image.icc.length, true);
    header.set(image.icc, 38);
  }
  header.set([65, 78, 73, 77], 30 + iccLength); view.setUint32(34 + iccLength, 6, true);
  view.setUint16(42 + iccLength, Math.min(65535, options?.loop ?? image.loop ?? 0), true);
  return {
    header, tail, height, pages,
    frame(delay: number, analysis: Parameters<typeof createWebpEncoder>[3], bounds: WebpRectangle) {
      if (!Number.isInteger(delay) || delay < 0 || delay > 0xffffff)
        throw new RangeError("Invalid WebP frame duration");
      const encoder = createWebpEncoder({ width: bounds.width, height: bounds.height, density: 72, orientation: 1 }, hasAlpha, { effort: options?.effort ?? 4, webpExact: options?.webpExact !== false }, analysis);
      const frameSize = 8 + analysis.length + (analysis.length & 1);
      const prefix = new Uint8Array(24 + encoder.header.length - 12);
      prefix.set([65, 78, 77, 70]);
      new DataView(prefix.buffer).setUint32(4, 16 + frameSize, true);
      for (const [at, value] of [[8, bounds.x / 2], [11, bounds.y / 2], [14, bounds.width - 1], [17, bounds.height - 1]] as const)
        prefix.set([value & 255, value >>> 8 & 255, value >>> 16 & 255], at);
      prefix.set([delay & 255, (delay >>> 8) & 255, (delay >>> 16) & 255, 3], 20);
      prefix.set(encoder.header.subarray(12), 24);
      return { ...encoder, header: prefix };
    }
  };
}

export function encodeWebpImage(
  img: RgbaImage,
  options?: Parameters<typeof createWebpEncoder>[2]
): Uint8Array {
  const data = img.data16 ? Uint8Array.from(img.data16, value => Math.round(value / 257)) : img.data;
  if (options?.lossless === false) {
    const height = options.pageHeight ?? img.pageHeight ?? img.height;
    if (!Number.isInteger(height) || height <= 0 || height > 16383 || img.height % height !== 0 || !Number.isInteger(img.width) || img.width <= 0 || img.width > 16383)
      throw new RangeError("Invalid lossy WebP dimensions");
    const frames: Uint8Array[] = [], delays: number[] = [];
    const frameLength = img.width * height * 4;
    for (let frame = 0; frame < img.height / height; frame++) {
      frames.push(encodeLossyWebp({ width: img.width, height, data: data.subarray(frame * frameLength, (frame + 1) * frameLength) }, { filterSharpness: options.filterSharpness ?? 0, filterType: options.filterType ?? 1, partitionLimit: options.partitionLimit ?? 0, segments: options.segments ?? 4, filterStrength: options.filterStrength ?? 60, preprocessing: options.preprocessing ?? 0, lowMemory: options.lowMemory ?? false, smartSubsample: options.smartSubsample ?? false, alphaCompression: options.alphaCompression ?? 1, alphaQuality: options.alphaQuality ?? 100, quality: options.quality ?? 80, effort: options.effort ?? 4 }));
      delays.push(typeof options.delay === "number" ? options.delay : (options.delay ?? img.delay)?.[frame] ?? 0);
    }
    return assembleLossyWebp(img, frames, height, delays, options);
  }
  let hasAlpha = false;
  for (let i = 3; i < data.length; i += 4)
    if (data[i]! < 255) {
      hasAlpha = true;
      break;
    }
  const height = options?.pageHeight ?? img.pageHeight ?? img.height;
  if (!Number.isInteger(height) || height <= 0 || height > 16384 || img.height % height !== 0)
    throw new RangeError("Invalid WebP page height");
  if (!Number.isInteger(img.width) || img.width <= 0 || img.width > 16384)
    throw new RangeError("Invalid WebP dimensions");
  const frameLength = img.width * height * 4;
  const pages = img.height / height;
  function* framePixels(frame: number, bounds?: WebpRectangle) {
    const steps = webpFramePixels(img.width, height, options?.webpNearLossless, options?.effort, options?.webpExact, bounds);
    let next = steps.next();
    while (!next.done) {
      if ("data" in next.value) { yield next.value.data; next = steps.next(); }
      else {
        const start = frame * frameLength + next.value.position;
        next = steps.next(data.subarray(start, start + next.value.length));
      }
    }
  }
  const analyze = (frame: number) => {
    let bounds: WebpRectangle | undefined;
    if (pages > 1) {
      const scan = webpFrameBounds(img.width, options?.webpExact !== false);
      for (const bytes of framePixels(frame)) scan.pixels(bytes);
      bounds = scan.finish();
    }
    const analysis = losslessAnalysis(bounds?.width ?? img.width, options?.effort ?? 4, options?.webpExact !== false);
    for (const bytes of framePixels(frame, bounds)) analysis.pixels(bytes);
    return { bounds, analysis: analysis.finish() };
  };
  const first = analyze(0);
  let frameBytes = 8 + first.analysis.length + (first.analysis.length & 1);
  for (let frame = 1; frame < pages; frame++) {
    const size = analyze(frame).analysis.length;
    frameBytes += 8 + size + (size & 1);
  }
  const animation = createWebpAnimation(img, hasAlpha, options, frameBytes);
  const parts: Uint8Array[] = animation ? [animation.header] : [];
  for (let frame = 0; frame < pages; frame++) {
    const delay = typeof options?.delay === "number" ? options.delay : (options?.delay ?? img.delay)?.[frame] ?? 0;
    const { bounds, analysis } = frame === 0 ? first : analyze(frame);
    const encoder = animation ? animation.frame(delay, analysis, bounds!) : createWebpEncoder(img, hasAlpha, options, analysis);
    parts.push(encoder.header);
    for (const bytes of framePixels(frame, bounds)) parts.push(encoder.pixels(bytes));
    parts.push(encoder.finish());
  }
  if (animation) parts.push(animation.tail);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function decodeVp8lStream(payload: Uint8Array, width: number, height: number): Uint8Array {
  const allocations: { position: number; data: Float64Array }[] = [];
  let end = 8;
  const word = (position: number) => {
    let low = 0,
      high = allocations.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1,
        item = allocations[mid]!;
      if (position < item.position) high = mid - 1;
      else if (position >= item.position + item.data.length * 8) low = mid + 1;
      else return { item, index: (position - item.position) / 8 };
    }
    throw new RangeError("Invalid WebP backing address");
  };
  const kernel = decodeWebpLossless(0, payload.length, width, height);
  let value = 0;
  while (true) {
    const step = kernel.next(value);
    if (step.done) {
      const raster = step.value,
        result = new Uint8Array(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        const cell = i < raster.length ? word(raster.position + i * 8) : undefined,
          p = cell ? cell.item.data[cell.index]! : 0;
        result[i * 4] = p >>> 16;
        result[i * 4 + 1] = p >>> 8;
        result[i * 4 + 2] = p;
        result[i * 4 + 3] = p >>> 24;
      }
      return result;
    }
    const effect = step.value;
    if (effect.kind === "byte") value = payload[effect.position] ?? 0;
    else if (effect.kind === "allocate") {
      value = end;
      allocations.push({ position: end, data: new Float64Array(effect.length / 8) });
      end += effect.length;
    } else {
      const { item, index } = word(effect.position);
      if (effect.kind === "get") value = item.data[index]!;
      else {
        item.data[index] = effect.value;
        value = 0;
      }
    }
  }
}

export function decodeWebpImage(bytes: Uint8Array, options?: { readonly page?: number }): RgbaImage {
  const meta = readWebpMetadata(bytes);
  if (meta.pages) {
    const steps = webpFrameSteps(bytes.length, options?.page ?? 0);
    let next = steps.next();
    while (!next.done) next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length));
    const frame = next.value;
    if (frame.x + frame.width > meta.width || frame.y + frame.height > meta.height)
      throw new Error("WebP frame exceeds canvas");
    const encoded = new Uint8Array(12 + frame.length);
    encoded.set(frame.header);
    encoded.set(bytes.subarray(frame.position, frame.position + frame.length), 12);
    let decoded = decodeWebpImage(encoded);
    if (decoded.width !== frame.width || decoded.height !== frame.height) throw new Error("Invalid WebP frame dimensions");
    // ImageMagick materializes the first frame on the canvas before disposal.
    // With no alpha channel, its zero-filled uncovered pixels are opaque black.
    if ((options?.page ?? 0) === 0 && (frame.width !== meta.width || frame.height !== meta.height)) {
      const data = new Uint8Array(meta.width * meta.height * 4);
      if (!decoded.hasAlpha) for (let at = 3; at < data.length; at += 4) data[at] = 255;
      for (let y = 0; y < frame.height; y++)
        data.set(decoded.data.subarray(y * frame.width * 4, (y + 1) * frame.width * 4), ((y + frame.y) * meta.width + frame.x) * 4);
      decoded = { ...decoded, width: meta.width, height: meta.height, data };
    }
    return { ...decoded, density: meta.density, ...(meta.orientation === undefined ? {} : { orientation: meta.orientation }),
      ...(meta.icc === undefined ? {} : { icc: meta.icc }),
      ...(meta.xmp === undefined ? {} : { xmp: meta.xmp }),
      ...(meta.resolution === undefined ? {} : { resolution: meta.resolution }),
      ...(meta.magickUnits === undefined ? {} : { magickUnits: meta.magickUnits }),
      ...(meta.exif === undefined ? {} : { exif: meta.exif }),
      delay: meta.delay!, loop: meta.loop!, disposal: frame.disposal,
      virtualCanvas: { width: meta.width, height: meta.height, x: (options?.page ?? 0) === 0 ? 0 : frame.x, y: (options?.page ?? 0) === 0 ? 0 : frame.y } };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { width, height } = meta;

  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const fourcc = String.fromCharCode(
      bytes[pos]!,
      bytes[pos + 1]!,
      bytes[pos + 2]!,
      bytes[pos + 3]!
    );
    const chunkSize = view.getUint32(pos + 4, true);
    const dataStart = pos + 8;
    if (dataStart + chunkSize > bytes.length) break;
    const payload = bytes.subarray(dataStart, dataStart + chunkSize);
    if (fourcc === "VP8 ") {
      const decoded = decodeLossyWebp(bytes);
      if (decoded.width !== width || decoded.height !== height || decoded.data.length !== width * height * 4)
        throw new Error("Invalid WebP decoded dimensions");
      return { ...meta, data: decoded.data };
    }
    if (fourcc === "VP8L" && payload.length >= 5 && payload[0] === 0x2f) {
      if (payload.length > 7 && payload[5] === 0x00 && payload[6] === 0x78) {
        try {
          const inflated = transformBytes(payload.subarray(6), { direction: "decode", format: "zlib" });
          if (inflated.length === width * height * 4) {
            return {
              width,
              height,
              data: inflated,
              format: "webp",
              space: "srgb",
              channels: meta.channels,
              depth: "uchar",
              density: meta.density,
              hasAlpha: meta.hasAlpha,
              ...(meta.icc === undefined ? {} : { icc: meta.icc }),
              ...(meta.xmp === undefined ? {} : { xmp: meta.xmp }),
              ...(meta.orientation !== undefined ? { orientation: meta.orientation } : {}),
              ...(meta.resolution === undefined ? {} : { resolution: meta.resolution }),
              ...(meta.magickUnits === undefined ? {} : { magickUnits: meta.magickUnits }),
              ...(meta.exif === undefined ? {} : { exif: meta.exif })
            };
          }
        } catch {
          // Fall through to standard VP8L bitstream decoder
        }
      }
      try {
        const decoded = decodeVp8lStream(payload, width, height);
        if (decoded && decoded.length === width * height * 4) {
          return {
            width,
            height,
            data: decoded,
            format: "webp",
            space: "srgb",
            channels: meta.channels,
            depth: "uchar",
            density: meta.density,
            hasAlpha: meta.hasAlpha,
            ...(meta.icc === undefined ? {} : { icc: meta.icc }),
            ...(meta.xmp === undefined ? {} : { xmp: meta.xmp }),
            ...(meta.orientation !== undefined ? { orientation: meta.orientation } : {}),
            ...(meta.resolution === undefined ? {} : { resolution: meta.resolution }),
            ...(meta.magickUnits === undefined ? {} : { magickUnits: meta.magickUnits }),
            ...(meta.exif === undefined ? {} : { exif: meta.exif })
          };
        }
      } catch {
        // Reject invalid image data below.
      }
    }
    pos = dataStart + chunkSize + (chunkSize & 1);
  }

  throw new Error("Invalid or unsupported WebP image data");
}
