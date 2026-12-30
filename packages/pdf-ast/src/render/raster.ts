import { retainedWindowScratch } from "./retained-window-scratch.js";
import { compositeInks, createInkSurface, inkSurfaces } from "./overprint.js";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import {pngPasses, writePngPixels} from "safe-bash-byte-codec-engine";
import {PagedStorage,IntegerTable} from "@poe-code/safe-fs/storage";
import type {PdfRetainedPage} from "../retained-document.js";
import {renderRetainedPagePixels,type PdfRetainedPixelOptions} from "./retained-page-pixels.js";
import {PdfFileSource} from "../source.js";
import {PdfStagingStorage} from "../staging-budget.js";
import type {PdfIndexStorage} from "../cos/object-index.js";
import {encodeSvgImageChunks} from "./svg-image-stream.js";
import type {PdfRetainedPngOptions} from "./retained-png.js";
import {PdfError} from "../errors.js";
import { encodeSvgPathDataChunks, svgPathSegment } from "./svg-path-stream.js";
import { operationEffects, readStoredOperations } from "../content/stored-operations.js";
import { readStoredClips } from "../content/stored-clips.js";
import { storedStrokeDash } from "./stored-dash.js";
import { StoredStrokePoints } from "./stored-stroke-points.js";
import { readStoredPathBlockSteps } from "../content/stored-path.js";
import { prepareRetainedImageSampler } from "./retained-image-sampling.js";
import { createTiffHeader, encodePackBitsRowSteps } from "./tiff-stream.js";
import { jpegEncodingProgram } from "./jpeg-stream.js";
import { pngResolutionChunk, pngIccChunk } from "./png-stream.js";
import { crc32 } from "safe-bash-checksum-engine/crc32";
import { encodePortableBitmapSteps } from "./portable-bitmap-stream.js";
import { getStandardFontOutlines } from "../fonts/standard-outlines.js";
import { encodeToXmlString, PageViewport } from "../vendor/pdfjs-fonts.mjs";
import { parseCosDocument, type ParsedCosDocument } from "../cos/parser.js";
import { PdfPage } from "../canvas.js";
import { dictGet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import type { PdfPixelStorage, PdfStoredOperations, PdfStoredClipPaths, PdfStoredPath, PdfClipPath, PdfDisplayList, PdfPaintGroup, PdfPaintOperation, PdfPathSegment, PdfRgbColor, PdfPlacedGlyph, PdfEvaluatedPath, PdfEvaluatedImage, PdfSoftMask } from "../ast.js";
import { applyPredictor, decodeFlate, encodeFlate, encodeLzw } from "../cos/filters.js";
import { CubicPoints } from "./cubic.js";
import { downscaleImage, sampleImageLinear, sampleSplashImage, sampleSplashAreaSteps, splashImageRange, type SplashImageArea } from "./image-sampling.js";
import { appendStrokePoint, strokePointAt, strokeOutlinePoints, type StrokePoint, type StrokeSubpath } from "./stroke.js";

export interface RgbaBitmap {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** Gray and mono modes encode already-converted opaque pixels; alpha is preserved as RGBA. */
export function *encodePngSteps(bitmap: RgbaBitmap, dpi?: number, dpiY = dpi, colorMode: "rgb" | "gray" | "mono" = "rgb", iccProfile?: Uint8Array): Generator<void, Uint8Array, void> {
  return (yield* encodeRgbaToPngSteps(bitmap.width, bitmap.height, bitmap.data, true, dpi, dpiY, colorMode, iccProfile));
}

export function *decodePngSteps(pngBytes: Uint8Array): Generator<void, RgbaBitmap, void> {
  let work = 0;
  if (pngBytes.length < 24 || pngBytes[0] !== 137 || pngBytes[1] !== 80 || pngBytes[2] !== 78 || pngBytes[3] !== 71) {
    throw new Error("Invalid PNG signature");
  }
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let width = 0, height = 0, bitDepth = 8, colorType = 2, interlaced = false;
  let plteChunk: Uint8Array | undefined;
  let trnsChunk: Uint8Array | undefined;
  const idatParts: Uint8Array[] = [];
  let pos = 8;
  while (pos + 8 <= pngBytes.length) {
    if (++work % 16384 === 0) yield;
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(pngBytes[pos + 4]!, pngBytes[pos + 5]!, pngBytes[pos + 6]!, pngBytes[pos + 7]!);
    const chunkData = pngBytes.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = view.getUint32(pos + 8, false);
      height = view.getUint32(pos + 12, false);
      bitDepth = chunkData[8]!;
      colorType = chunkData[9]!;
      if (chunkData[10] !== 0 || chunkData[11] !== 0 || (chunkData[12] !== 0 && chunkData[12] !== 1)) throw new Error("Unsupported PNG encoding");
      interlaced = chunkData[12] === 1;
    } else if (type === "PLTE") {
      plteChunk = chunkData;
    } else if (type === "tRNS") {
      trnsChunk = chunkData;
    } else if (type === "IDAT") {
      idatParts.push(chunkData);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  const totalIdat = idatParts.reduce((s, c) => s + c.length, 0);
  const mergedIdat = new Uint8Array(totalIdat);
  let off = 0;
  for (const part of idatParts) {
    if (++work % 16384 === 0) yield;
    mergedIdat.set(part, off);
    off += part.length;
  }
  const inflated = decodeFlate(mergedIdat);
  const colors = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const data = new Uint8Array(width * height * 4);
  // Preserve the PDF renderer's grayscale fallback for missing palette entries.
  const palette = colorType === 3 ? Uint8Array.from({length: 768}, (_, i) => Math.floor(i / 3)) : undefined;
  if (palette && plteChunk) palette.set(plteChunk.subarray(0, Math.min(768, plteChunk.length - plteChunk.length % 3)));
  let passOffset = 0;
  for (const pass of pngPasses(width, height, interlaced)) {
    const rowBytes = Math.max(1, Math.ceil(pass.width * colors * bitDepth / 8));
    const end = passOffset + (rowBytes + 1) * pass.height;
    const unpredicted = applyPredictor(inflated.subarray(passOffset, interlaced ? end : inflated.length), {
      Predictor: 15, Columns: pass.width, Colors: colors, BitsPerComponent: bitDepth
    });
    passOffset = end;
    // Coalesce byte-aligned, noninterlaced rows to reduce Wasm calls for narrow images.
    const separateRows = interlaced || pass.width * colors * bitDepth % 8 !== 0;
    const columns = separateRows ? pass.width : pass.width * pass.height, rows = separateRows ? pass.height : 1;
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x += 4096) {
      const count = Math.min(4096, columns - x), offset = y * rowBytes + x * colors * bitDepth / 8;
      const length = Math.ceil(count * colors * bitDepth / 8);
      let row = unpredicted.subarray(offset, offset + length);
      if (row.length < length) {
        const available = row.length, padded = new Uint8Array(length);
        padded.set(row);
        // Missing rows recover as zero samples with opaque explicit alpha.
        if (colorType === 4 || colorType === 6) {
          const sampleBytes = bitDepth / 8;
          for (let at = (colors - 1) * sampleBytes; at < length; at += colors * sampleBytes) {
            if (at >= available) padded[at] = 255;
          }
        }
        row = padded;
      }
      const start = ((pass.y + y * pass.dy) * width + pass.x + x * pass.dx) * 4;
      writePngPixels(row, data.subarray(start, start + ((count - 1) * pass.dx + 1) * 4), bitDepth, colorType, palette, trnsChunk, undefined, pass.dx);
      if ((work += count) >= 16384) { work = 0; yield; }
    }
  }
  return { width, height, data };
}

export interface PdfCropRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface RenderToPngOptions {
  readonly colorProfiles?: import("../content/icc-color.js").PdfColorProfiles | undefined;
  readonly overprint?: boolean | undefined;
  /** Maximum content nesting at a Form invocation (default 100); independent of COS parser depth. */
  readonly maxFormDepth?: number | undefined;
  /** Suppress glyph painting while retaining text clipping for nontext backgrounds. */
  readonly hideText?: boolean | undefined;
  readonly cairoSolidColors?: boolean | undefined;
  readonly splashImageSampling?: boolean | undefined;
  readonly scale?: number | undefined;
  readonly dpi?: number | undefined;
  readonly dpiX?: number | undefined;
  readonly dpiY?: number | undefined;
  readonly useCropBox?: boolean | undefined;
  /** Output pixel slice; negative origins retain outside-page background padding. */
  readonly cropRect?: PdfCropRect | undefined;
  readonly background?: PdfRgbColor | undefined;
  readonly transparent?: boolean | undefined;
  readonly hideAnnotations?: boolean | undefined;
  /** Cairo image-surface quality hints; font coverage remains grayscale. */
  readonly cairoAntialias?: "default" | "none" | "gray" | "subpixel" | "fast" | "good" | "best" | undefined;
  readonly antialiasText?: boolean | undefined;
  readonly antialiasVector?: boolean | undefined;
  readonly thinLineMode?: "none" | "solid" | "shape" | undefined;
}

export function *encodeJpegSteps(bitmap: RgbaBitmap, quality = 90, colorSpace: "rgb" | "cmyk" | "gray" = "rgb", dpi = 72, dpiY = dpi, progressive = false, optimize = false, inputSamples = false): Generator<void, Uint8Array, void> {
  const width = Math.max(1, bitmap.width);
  const program = jpegEncodingProgram(width, bitmap.height, quality, colorSpace, dpi, dpiY, progressive, optimize, inputSamples);
  const components = inputSamples ? colorSpace === "gray" ? 1 : colorSpace === "cmyk" ? 4 : 3 : 4;
  const chunks: Uint8Array[] = []; let length = 0;
  let step = program.next();
  while (!step.done) {
    if (step.value instanceof Uint8Array) { chunks.push(step.value); length += step.value.length; step = program.next(); }
    else if (step.value) {
      const { rowStart, rowCount } = step.value;
      step = program.next(bitmap.data.subarray(rowStart * width * components, (rowStart + rowCount) * width * components));
    } else { yield; step = program.next(); }
  }
  const output = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}

export function *encodePpmSteps(bitmap: RgbaBitmap): Generator<void, Uint8Array, void> {
  return yield* encodePortableBitmapSteps("ppm", bitmap);
}

export function *encodePgmSteps(bitmap: RgbaBitmap): Generator<void, Uint8Array, void> {
  return yield* encodePortableBitmapSteps("pgm", bitmap);
}

export type TiffCompressionMode = "none" | "packbits" | "deflate" | "lzw" | "jpeg";

export function *encodeTiffSteps(
  bitmap: RgbaBitmap,
  dpi: number | readonly [number, number] = 72,
  compression: TiffCompressionMode = "none",
  dpiY = typeof dpi === "number" ? dpi : dpi[1],
  grayscale = false,
  monochrome = false,
  cmyk = false,
  alpha = false
): Generator<void, Uint8Array, void> {
  if (alpha && (cmyk || grayscale || monochrome || compression === "jpeg")) throw new RangeError("Alpha TIFF requires RGB samples and lossless compression");
  if (cmyk && (grayscale || monochrome || compression === "jpeg")) throw new RangeError("CMYK TIFF requires color samples and lossless compression");
  let work = 0;
  const { width, height, data } = bitmap;
  if (monochrome && compression === "jpeg") throw new RangeError("JPEG compression does not support monochrome TIFF");
  grayscale ||= monochrome;
  const samples = cmyk || alpha ? 4 : grayscale ? 1 : 3;
  const rowStride = monochrome ? Math.ceil(width / 8) : width * samples;
  const rawRgb = new Uint8Array(rowStride * height);
  for (let i = 0, j = 0; i < data.length; i += 4, j += samples) {
    if (++work % 16384 === 0) yield;
    if (monochrome) {
      const pixel = i / 4, x = pixel % width;
      if (data[i]! >= 128) rawRgb[Math.floor(pixel / width) * rowStride + (x >>> 3)]! |= 0x80 >>> (x % 8);
      continue;
    }
    if (grayscale) {
      rawRgb[j] = Math.round((30 * data[i]! + 59 * data[i + 1]! + 11 * data[i + 2]!) / 100);
      continue;
    }
    rawRgb[j] = data[i]!;
    rawRgb[j + 1] = data[i + 1]!;
    rawRgb[j + 2] = data[i + 2]!;
    if (cmyk || alpha) rawRgb[j + 3] = data[i + 3]!;
  }

  let stripBytes: Uint8Array = rawRgb;
  let compressionTag = 1;
  if (compression === "deflate") {
    compressionTag = 8;
    stripBytes = encodeFlate(rawRgb);
  } else if (compression === "packbits") {
    compressionTag = 32773;
    const packed: number[] = [];
    for (let y = 0; y < height; y++) {
    if (++work % 16384 === 0) yield;
      const row = rawRgb.subarray(y * rowStride, (y + 1) * rowStride);
      packed.push(...(yield* encodePackBitsRowSteps(row)));
    }
    stripBytes = new Uint8Array(packed);
  } else if (compression === "lzw") {
    compressionTag = 5;
    stripBytes = encodeLzw(rawRgb);
  } else if (compression === "jpeg") {
    compressionTag = 7;
    stripBytes = yield* encodeJpegSteps(bitmap, 90, grayscale ? "gray" : "rgb");
  }

  const header = createTiffHeader(width, height, dpi, compressionTag, stripBytes.length, dpiY, grayscale, monochrome, cmyk, alpha);
  const output = new Uint8Array(header.length + stripBytes.length); output.set(header); output.set(stripBytes, header.length);
  return output;
}

export function *encodePbmSteps(bitmap: RgbaBitmap): Generator<void, Uint8Array, void> {
  return yield* encodePortableBitmapSteps("pbm", bitmap);
}

export function *rotateRgbaBitmapQuarterTurnsSteps(bitmap: RgbaBitmap, degrees: number): Generator<void, RgbaBitmap, void> {
  let work = 0;
  const norm = ((Math.round(degrees / 90) * 90) % 360 + 360) % 360;
  if (norm === 0) return bitmap;
  const srcW = bitmap.width;
  const srcH = bitmap.height;
  if (norm === 180) {
    const out = new Uint8Array(srcW * srcH * 4);
    for (let y = 0; y < srcH; y++) {
    if (++work % 16384 === 0) yield;
      for (let x = 0; x < srcW; x++) {
    if (++work % 16384 === 0) yield;
        const sIdx = (y * srcW + x) * 4;
        const dIdx = ((srcH - 1 - y) * srcW + (srcW - 1 - x)) * 4;
        out[dIdx] = bitmap.data[sIdx]!;
        out[dIdx + 1] = bitmap.data[sIdx + 1]!;
        out[dIdx + 2] = bitmap.data[sIdx + 2]!;
        out[dIdx + 3] = bitmap.data[sIdx + 3]!;
      }
    }
    return { width: srcW, height: srcH, data: out };
  }
  const dstW = srcH;
  const dstH = srcW;
  const out = new Uint8Array(dstW * dstH * 4);
  for (let y = 0; y < srcH; y++) {
    if (++work % 16384 === 0) yield;
    for (let x = 0; x < srcW; x++) {
    if (++work % 16384 === 0) yield;
      const sIdx = (y * srcW + x) * 4;
      const dx = norm === 90 ? srcH - 1 - y : y;
      const dy = norm === 90 ? x : srcW - 1 - x;
      const dIdx = (dy * dstW + dx) * 4;
      out[dIdx] = bitmap.data[sIdx]!;
      out[dIdx + 1] = bitmap.data[sIdx + 1]!;
      out[dIdx + 2] = bitmap.data[sIdx + 2]!;
      out[dIdx + 3] = bitmap.data[sIdx + 3]!;
    }
  }
  return { width: dstW, height: dstH, data: out };
}

export function getBitmapCropRect(width: number, height: number, rect: PdfCropRect): PdfCropRect {
  return getRasterCropRect(width, height, { ...rect, x: Math.max(0, rect.x), y: Math.max(0, rect.y) });
}

/** Align reversed pixel axes with the continuous page edge before rotating the
 * integer bitmap. Rounded extent surplus belongs at the far output edge. */
export function getRotatedRasterOrigin(page: Pick<PdfDisplayList, "height" | "origin" | "rotation">,
  crop: PdfCropRect, scaleX: number, scaleY: number, box: readonly [number, number, number, number]): readonly [number, number] {
  const [x, y] = page.origin ?? [0, 0];
  return [
    x - (page.rotation === 180 || page.rotation === 270 ? (crop.x + crop.width) / scaleX - box[2] : 0),
    y + (page.rotation === 90 || page.rotation === 180 ? (crop.y + crop.height) / scaleY - page.height + box[1] : 0),
  ];
}

/** Raster page slices retain outside-page origins; bitmap extraction stays clipped. */
export function getRasterCropRect(width: number, height: number, rect: PdfCropRect): PdfCropRect {
  const x0 = Math.min(width - 1, Math.round(rect.x));
  const y0 = Math.min(height - 1, Math.round(rect.y));
  const maxW = Math.max(1, width - x0);
  const maxH = Math.max(1, height - y0);
  const w = rect.width > 0 ? Math.max(1, Math.min(maxW, Math.round(rect.width))) : maxW;
  const h = rect.height > 0 ? Math.max(1, Math.min(maxH, Math.round(rect.height))) : maxH;
  return { x: x0, y: y0, width: w, height: h };
}

export function *cropRgbaBitmapSteps(bitmap: RgbaBitmap, rect: PdfCropRect): Generator<void, RgbaBitmap, void> {
  let work = 0;
  const { x: x0, y: y0, width: w, height: h } = getBitmapCropRect(bitmap.width, bitmap.height, rect);
  const out = new Uint8Array(w * h * 4);
  for (let dy = 0; dy < h; dy++) {
    if (++work % 16384 === 0) yield;
    const srcRowStart = ((y0 + dy) * bitmap.width + x0) * 4;
    const dstRowStart = dy * w * 4;
    out.set(bitmap.data.subarray(srcRowStart, srcRowStart + w * 4), dstRowStart);
  }
  return { width: w, height: h, data: out };
}

function *crc32Steps(bytes: Uint8Array): Generator<void, number, void> {
  let crc = 0;
  for (let at = 0; at < bytes.length; at += 16384) { crc = crc32(bytes.subarray(at, at + 16384), crc); yield; }
  return crc;
}

function *makePngChunkSteps(type: string, data: Uint8Array): Generator<void, Uint8Array, void> {
  let work = 0;
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) { if (++work % 16384 === 0) yield; out[4 + i] = type.charCodeAt(i); }
  out.set(data, 8);
  const crc = (yield* crc32Steps(out.subarray(4, 8 + data.length)));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

export function *encodeRgbaToPngSteps(width: number, height: number, rgba: Uint8Array, consumeInput = false, dpi?: number, dpiY = dpi, colorMode: "rgb" | "gray" | "mono" = "rgb", iccProfile?: Uint8Array): Generator<void, Uint8Array, void> {
  let work = 0;
  let opaque = consumeInput && width >= 1 && height >= 1 && rgba.length >= height * (width * 3 + 1);
  if (opaque) {
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] !== 255) { opaque = false; break; }
    }
  }
  const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  const grayscale = opaque && colorMode !== "rgb";
  ihdr[8] = grayscale && colorMode === "mono" ? 1 : 8;
  ihdr[9] = grayscale ? 0 : opaque ? 2 : 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  let rawScanlines: Uint8Array;
  if (grayscale) {
    const rowBytes = (colorMode === "mono" ? Math.ceil(width / 8) : width) + 1;
    rawScanlines = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (++work % 16384 === 0) yield;
        const value = rgba[(y * width + x) * 4]!;
        const rowStart = y * rowBytes + 1;
        if (colorMode === "mono") rawScanlines[rowStart + (x >> 3)]! |= (value >= 128 ? 1 : 0) << (7 - (x & 7));
        else rawScanlines[rowStart + x] = value;
      }
    }
  } else if (opaque) {
    const rowBytes = width * 3 + 1;
    for (let y = 0; y < height; y++) {
      if (++work % 16384 === 0) yield;
      const rowStart = y * rowBytes;
      let src = y * width * 4;
      const r0 = rgba[src]!, g0 = rgba[src + 1]!, b0 = rgba[src + 2]!;
      rgba[rowStart] = 0;
      rgba[rowStart + 1] = r0;
      rgba[rowStart + 2] = g0;
      rgba[rowStart + 3] = b0;
      src += 4;
      let dst = rowStart + 4;
      for (let x = 1; x < width; x++) {
        const r = rgba[src]!, g = rgba[src + 1]!, b = rgba[src + 2]!;
        rgba[dst] = r;
        rgba[dst + 1] = g;
        rgba[dst + 2] = b;
        src += 4;
        dst += 3;
      }
    }
    rawScanlines = rgba.subarray(0, height * rowBytes);
  } else {
    const stride = width * 4;
    rawScanlines = new Uint8Array((stride + 1) * height);
    for (let y = 0; y < height; y++) {
      if (++work % 16384 === 0) yield;
      const rowStart = y * (stride + 1);
      rawScanlines[rowStart] = 0; // Filter type 0 (None)
      rawScanlines.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
    }
    if (consumeInput && rgba.byteOffset === 0 && typeof (rgba.buffer as ArrayBuffer & { transfer?: (n: number) => ArrayBuffer }).transfer === "function") {
      try { (rgba.buffer as ArrayBuffer & { transfer: (n: number) => ArrayBuffer }).transfer(0); } catch { /* Detachment is best effort for host buffers. */ }
    }
  }

  const compressed = encodeFlate(rawScanlines);
  if (typeof (rawScanlines.buffer as ArrayBuffer & { transfer?: (n: number) => ArrayBuffer }).transfer === "function" && rawScanlines.byteOffset === 0) {
    try { (rawScanlines.buffer as ArrayBuffer & { transfer: (n: number) => ArrayBuffer }).transfer(0); } catch { /* Detachment is best effort for host buffers. */ }
  }
  const ihdrChunk = (yield* makePngChunkSteps("IHDR", ihdr));
  const idatChunk = (yield* makePngChunkSteps("IDAT", compressed));
  if (typeof (compressed.buffer as ArrayBuffer & { transfer?: (n: number) => ArrayBuffer }).transfer === "function" && compressed.byteOffset === 0 && compressed.byteLength === compressed.buffer.byteLength) {
    try { (compressed.buffer as ArrayBuffer & { transfer: (n: number) => ArrayBuffer }).transfer(0); } catch { /* Detachment is best effort for host buffers. */ }
  }
  const iendChunk = (yield* makePngChunkSteps("IEND", new Uint8Array(0)));

  const resolution = dpi === undefined ? new Uint8Array(0) : pngResolutionChunk(dpi, dpiY);
  const profileChunk = iccProfile ? pngIccChunk(iccProfile) : new Uint8Array();
  const total = signature.length + ihdrChunk.length + profileChunk.length + resolution.length + idatChunk.length + iendChunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of [signature, ihdrChunk, profileChunk, resolution, idatChunk, iendChunk]) {
    if (++work % 16384 === 0) yield;
    out.set(part, offset);
    offset += part.length;
  }
  if (typeof (idatChunk.buffer as ArrayBuffer & { transfer?: (n: number) => ArrayBuffer }).transfer === "function" && idatChunk.byteOffset === 0 && idatChunk.byteLength === idatChunk.buffer.byteLength) {
    try { (idatChunk.buffer as ArrayBuffer & { transfer: (n: number) => ArrayBuffer }).transfer(0); } catch { /* Detachment is best effort for host buffers. */ }
  }
  return out;
}

function blendChannelSeparable(cb: number, cs: number, mode: string): number {
  switch (mode) {
    case "Multiply":
      return cb * cs;
    case "Screen":
      return cb + cs - cb * cs;
    case "Overlay":
      return cb <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case "Darken":
      return Math.min(cb, cs);
    case "Lighten":
      return Math.max(cb, cs);
    case "ColorDodge":
      return cb === 0 ? 0 : cs >= 1 ? 1 : Math.min(1, cb / (1 - cs));
    case "ColorBurn":
      return cb === 1 ? 1 : cs <= 0 ? 0 : 1 - Math.min(1, (1 - cb) / cs);
    case "HardLight":
      return cs <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case "SoftLight": {
      if (cs <= 0.5) {
        return cb - (1 - 2 * cs) * cb * (1 - cb);
      }
      const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return cb + (2 * cs - 1) * (d - cb);
    }
    case "Difference":
      return Math.abs(cb - cs);
    case "Exclusion":
      return cb + cs - 2 * cb * cs;
    default:
      return cs;
  }
}

function pdfLum(r: number, g: number, b: number): number {
  return 0.3 * r + 0.59 * g + 0.11 * b;
}

function pdfClipColor(r: number, g: number, b: number): [number, number, number] {
  const l = pdfLum(r, g, b);
  const n = Math.min(r, g, b);
  const x = Math.max(r, g, b);
  let cr = r, cg = g, cb = b;
  if (n < 0 && l - n > 1e-7) {
    cr = l + ((cr - l) * l) / (l - n);
    cg = l + ((cg - l) * l) / (l - n);
    cb = l + ((cb - l) * l) / (l - n);
  }
  if (x > 1 && x - l > 1e-7) {
    cr = l + ((cr - l) * (1 - l)) / (x - l);
    cg = l + ((cg - l) * (1 - l)) / (x - l);
    cb = l + ((cb - l) * (1 - l)) / (x - l);
  }
  return [Math.max(0, Math.min(1, cr)), Math.max(0, Math.min(1, cg)), Math.max(0, Math.min(1, cb))];
}

function pdfSetLum(r: number, g: number, b: number, l: number): [number, number, number] {
  const d = l - pdfLum(r, g, b);
  return pdfClipColor(r + d, g + d, b + d);
}

function pdfSat(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function pdfSetSat(r: number, g: number, b: number, s: number): [number, number, number] {
  const arr: Array<{ idx: number; val: number }> = [
    { idx: 0, val: r },
    { idx: 1, val: g },
    { idx: 2, val: b },
  ].sort((a, b2) => a.val - b2.val);
  const cMin = arr[0]!.val;
  const cMid = arr[1]!.val;
  const cMax = arr[2]!.val;
  const out = [0, 0, 0];
  if (cMax > cMin) {
    out[arr[1]!.idx] = ((cMid - cMin) * s) / (cMax - cMin);
    out[arr[2]!.idx] = s;
  }
  out[arr[0]!.idx] = 0;
  return [out[0]!, out[1]!, out[2]!];
}

function computePdfBlendRgb(
  cbR: number,
  cbG: number,
  cbB: number,
  csR: number,
  csG: number,
  csB: number,
  mode: string
): [number, number, number] {
  if (mode === "Hue") {
    const [sr, sg, sb] = pdfSetSat(csR, csG, csB, pdfSat(cbR, cbG, cbB));
    return pdfSetLum(sr, sg, sb, pdfLum(cbR, cbG, cbB));
  }
  if (mode === "Saturation") {
    const [sr, sg, sb] = pdfSetSat(cbR, cbG, cbB, pdfSat(csR, csG, csB));
    return pdfSetLum(sr, sg, sb, pdfLum(cbR, cbG, cbB));
  }
  if (mode === "Color") {
    return pdfSetLum(csR, csG, csB, pdfLum(cbR, cbG, cbB));
  }
  if (mode === "Luminosity") {
    return pdfSetLum(cbR, cbG, cbB, pdfLum(csR, csG, csB));
  }
  return [
    blendChannelSeparable(cbR, csR, mode),
    blendChannelSeparable(cbG, csG, mode),
    blendChannelSeparable(cbB, csB, mode),
  ];
}

function blendPixel(
  rgba: Uint8Array,
  width: number,
  height: number,
  px: number,
  py: number,
  color: PdfRgbColor,
  alpha: number,
  blendMode?: string,
  clipMask?: Uint8Array,
  groupAlpha?: Float32Array
): void {
  if (px < 0 || py < 0 || px >= width || py >= height || alpha <= 0) return;
  const a = Math.min(1, Math.max(0, alpha)) * (clipMask ? (clipMask.length === width * height ? clipMask[py * width + px]! : clipMask[(py * width + px) * 4 + 3]!) / 255 : 1);
  const idx = (py * width + px) * 4;
  if (groupAlpha) {
    const pixel = py * width + px;
    groupAlpha[pixel] = a + groupAlpha[pixel]! * (1 - a);
  }
  if (compositeInks(rgba, idx, color, a, blendMode)) return;
  const csR = Math.min(1, Math.max(0, color.r));
  const csG = Math.min(1, Math.max(0, color.g));
  const csB = Math.min(1, Math.max(0, color.b));
  const dstA = rgba[idx + 3]! / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  const cbR = rgba[idx]! / 255;
  const cbG = rgba[idx + 1]! / 255;
  const cbB = rgba[idx + 2]! / 255;
  // Opaque destinations keep unit output alpha; retain the general path for NaN.
  if (dstA === 1 && Number.isFinite(a) && (!blendMode || blendMode === "Normal" || blendMode === "Compatible")) {
    rgba[idx] = Math.round((csR * a + cbR * (1 - a)) * 255);
    rgba[idx + 1] = Math.round((csG * a + cbG * (1 - a)) * 255);
    rgba[idx + 2] = Math.round((csB * a + cbB * (1 - a)) * 255);
    return;
  }
  let bR = csR, bG = csG, bB = csB;
  if (blendMode && blendMode !== "Normal" && blendMode !== "Compatible") {
    [bR, bG, bB] = computePdfBlendRgb(cbR, cbG, cbB, csR, csG, csB, blendMode);
  }
  const effR = (1 - dstA) * csR + dstA * bR;
  const effG = (1 - dstA) * csG + dstA * bG;
  const effB = (1 - dstA) * csB + dstA * bB;
  rgba[idx] = Math.round(((effR * a + cbR * dstA * (1 - a)) / outA) * 255);
  rgba[idx + 1] = Math.round(((effG * a + cbG * dstA * (1 - a)) / outA) * 255);
  rgba[idx + 2] = Math.round(((effB * a + cbB * dstA * (1 - a)) / outA) * 255);
  rgba[idx + 3] = Math.round(outA * 255);
}

interface Edge {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Suspend only at bounded path batches; the async raster driver supplies I/O. */
function* pathSegmentBlocks(segments: readonly PdfPathSegment[], stored: PdfStoredPath | undefined, input: RasterImageInput | undefined): Generator<Iterable<PdfPathSegment> | undefined> {
  if (!stored) { yield segments; return; }
  if (!input) throw new Error("Stored PDF paths require the asynchronous raster driver");
  for (const request of readStoredPathBlockSteps(stored, input.signal)) {
    let block: Iterable<PdfPathSegment> | undefined;
    input.pathRequest = async () => { block = await request(); };
    yield;
    yield block!;
  }
}

function* replayClips(clips: readonly PdfClipPath[] | undefined, stored: PdfStoredClipPaths | undefined, input?: RasterImageInput): Generator<PdfClipPath | undefined> {
  if (clips) yield* clips;
  if (!stored) return;
  if (!input) throw new Error("Stored clips require the asynchronous raster driver");
  const source = readStoredClips(stored, input.signal);
  while (true) {
    let next: IteratorResult<Extract<PdfClipPath, {segments: unknown}>> | undefined;
    input.pathRequest = async () => { next = await source.next(); };
    yield;
    if (next!.done) return;
    yield next!.value;
  }
}

function *projectStrokeSubpaths(segments: readonly PdfPathSegment[], pageHeight: number, scale: number,
  toScreen = (x: number, y: number): StrokePoint => [x * scale, (pageHeight - y) * scale],
  stored?: PdfStoredPath, input?: RasterImageInput
): Generator<StrokeSubpath | null, void, void> {
  let work = 0;
  const fresh = (): StrokePoint[] | StoredStrokePoints => stored && input
    ? new StoredStrokePoints(stored.storage, function* (action) { input.pathRequest = action; yield null; }, input.signal)
    : [];
  let points = fresh();
  let current: StrokePoint = [0, 0];
  let cubic: CubicPoints | undefined;
  for (const block of pathSegmentBlocks(segments, stored, input)) {
    if (!block) { yield null; continue; }
    for (const segment of block) {
      if (++work % 16384 === 0) yield null;
      if (segment.kind === "move") {
        if (points.length) yield { points, closed: false };
        current = toScreen(segment.x, segment.y);
        points = fresh(); yield* appendStrokePoint(points, current);
      } else if (segment.kind === "line") {
        if (!points.length) yield* appendStrokePoint(points, current);
        current = toScreen(segment.x, segment.y);
        yield* appendStrokePoint(points, current);
      } else if (segment.kind === "cubic") {
        if (!points.length) yield* appendStrokePoint(points, current);
        const a = toScreen(segment.x1, segment.y1), b = toScreen(segment.x2, segment.y2);
        const end = toScreen(segment.x, segment.y);
        let first = true;
        for (const point of (cubic ??= new CubicPoints()).reset(current[0], current[1], a[0], a[1], b[0], b[1], end[0], end[1])) {
          if (first) { first = false; continue; }
          if (++work % 16384 === 0) yield null;
          yield* appendStrokePoint(points, point);
        }
        current = end;
      } else if (segment.kind === "close") {
        if (points.length) {
          yield { points, closed: true };
          current = yield* strokePointAt(points, 0);
          points = fresh();
        }
      } else if (segment.kind === "rect") {
        if (points.length) yield { points, closed: false };
        const first = toScreen(segment.x, segment.y);
        yield { points: [first, toScreen(segment.x + segment.width, segment.y),
          toScreen(segment.x + segment.width, segment.y + segment.height), toScreen(segment.x, segment.y + segment.height)], closed: true };
        current = first;
        points = fresh();
      }
    }
  }
  if (points.length) yield { points, closed: false };
}

/** Replayable fill geometry. Only the current segment and cubic subdivision
 * stack are resident; each scanline can traverse edges without a path copy.
 * Project directly into scalar endpoints, preserving the subtraction/multiplication
 * order without allocating intermediate point pairs for every segment. */
function screenFillEdges(segments: readonly PdfPathSegment[], scale: number, originX: number, pageTop: number,
  offsetX: number, offsetY: number, stored?: PdfStoredPath, input?: RasterImageInput, degenerateOnly = false, collapsed?: Edge[], scaleY = scale): Iterable<Edge | undefined> {
  return { [Symbol.iterator](): IterableIterator<Edge | undefined> {
    let currentX = 0, currentY = 0, firstX = 0, firstY = 0, points = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, work = 0;
    const blocks = pathSegmentBlocks(segments, stored, input);
    let block: Iterator<PdfPathSegment> | undefined, curve: CubicPoints | undefined;
    let curveX = 0, curveY = 0, finished = false, pause = false;
    let cubic: CubicPoints | undefined;
    // A segment emits at most a closing edge and four rectangle sides. Curves
    // retain only their subdivision iterator, never the full projected outline.
    const pending: Edge[] = [];
    let pendingAt = 0, pendingCount = 0;
    function edge(x0: number, y0: number, x1: number, y1: number): void {
      if (degenerateOnly || collapsed) {
        // Once a subpath spans both axes it cannot become collapsed later.
        if (!(minX < maxX && minY < maxY)) {
          minX = Math.min(minX, x0, x1); maxX = Math.max(maxX, x0, x1);
          minY = Math.min(minY, y0, y1); maxY = Math.max(maxY, y0, y1);
        }
      }
      if (!degenerateOnly) pending[pendingCount++] = { x0, y0, x1, y1 };
    }
    function finish(): void {
      // Only axis-aligned collapsed subpaths need minimum coverage here.
      // Sloping edges already participate in the scanline crossing algorithm.
      if ((minX === maxX && minY < maxY) || (minY === maxY && minX < maxX)) {
        const edge = { x0: minX, y0: minY, x1: maxX, y1: maxY };
        if (degenerateOnly) pending[pendingCount++] = edge;
        // Match the existing small-edge cache limit. The extra entry marks
        // overflow; complex paths retain the bounded replay route.
        else if (collapsed && collapsed.length <= 128) collapsed.push(edge);
      }
      minX = minY = Infinity; maxX = maxY = -Infinity;
    }
    return {
      [Symbol.iterator]() { return this; },
      next(): IteratorResult<Edge | undefined> {
        try {
          for (;;) {
            if (pause) { pause = false; return { done: false, value: undefined }; }
            if (pendingAt < pendingCount) return { done: false, value: pending[pendingAt++] };
            // Keep the at-most-five slots allocated across segments. Truncating
            // the array makes each next edge grow an empty backing store.
            pendingCount = pendingAt = 0;
            if (finished) return { done: true, value: undefined };
            if (curve) {
              if (!curve.advance()) { curve = undefined; continue; }
              if (++work % 16384 === 0) pause = true;
              edge(currentX, currentY, curve.x, curve.y);
              currentX = curve.x; currentY = curve.y; points++;
              if (degenerateOnly && minX < maxX && minY < maxY) {
                currentX = curveX; currentY = curveY; curve.return?.(); curve = undefined;
              }
              continue;
            }
            if (!block) {
              const next = blocks.next();
              if (next.done) {
                if (points > 1) edge(currentX, currentY, firstX, firstY);
                finish(); finished = true; continue;
              }
              if (!next.value) return { done: false, value: undefined };
              block = next.value[Symbol.iterator]();
            }
            const next = block.next();
            if (next.done) { block = undefined; continue; }
            const segment = next.value;
            if (++work % 16384 === 0) pause = true;
            if (segment.kind === "move" || segment.kind === "rect") {
              if (points > 1) edge(currentX, currentY, firstX, firstY);
              finish();
              currentX = (segment.x - originX) * scale - offsetX;
              currentY = (pageTop - segment.y) * scaleY - offsetY;
              firstX = currentX; firstY = currentY; points = 1;
              if (segment.kind === "rect") {
                const right = (segment.x + segment.width - originX) * scale - offsetX;
                const top = (pageTop - (segment.y + segment.height)) * scaleY - offsetY;
                for (let side = 0; side < 4; side++) {
                  edge(side === 0 || side === 3 ? currentX : right, side < 2 ? currentY : top,
                    side < 2 ? right : currentX, side === 0 || side === 3 ? currentY : top);
                }
                finish(); points = 0;
              }
            } else if (segment.kind === "line") {
              if (!points) { firstX = currentX; firstY = currentY; points = 1; }
              const x = (segment.x - originX) * scale - offsetX, y = (pageTop - segment.y) * scaleY - offsetY;
              edge(currentX, currentY, x, y);
              currentX = x; currentY = y; points++;
            } else if (segment.kind === "cubic") {
              if (!points) { firstX = currentX; firstY = currentY; points = 1; }
              curveX = (segment.x - originX) * scale - offsetX;
              curveY = (pageTop - segment.y) * scaleY - offsetY;
              // Later curves cannot make an already two-dimensional subpath
              // collapsed. The ordinary fill still subdivides every curve.
              if (degenerateOnly && minX < maxX && minY < maxY) {
                currentX = curveX; currentY = curveY; points++; continue;
              }
              curve = (cubic ??= new CubicPoints()).reset(currentX, currentY,
                (segment.x1 - originX) * scale - offsetX, (pageTop - segment.y1) * scaleY - offsetY,
                (segment.x2 - originX) * scale - offsetX, (pageTop - segment.y2) * scaleY - offsetY, curveX, curveY);
              curve.advance(); // The initial point is already currentX/currentY.
            } else {
              if (points > 1) edge(currentX, currentY, firstX, firstY);
              finish();
              if (points) { currentX = firstX; currentY = firstY; }
              points = 0;
            }
          }
        } catch (error) { this.return!(); throw error; }
      },
      return(): IteratorResult<Edge | undefined> {
        finished = true; pause = false; pending.length = 0;
        curve?.return?.(); block?.return?.(); blocks.return(undefined);
        curve = block = undefined;
        return { done: true, value: undefined };
      }
    };
  }};
}

function inverseStrokeMatrix(matrix: NonNullable<PdfEvaluatedPath["strokeMatrix"]>): number[] | undefined {
  const [a, b, c, d, e, f] = matrix;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || det === 0) return undefined;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

// Adapted from PDF.js CanvasGraphics.getScaleForStroking/rescaleAndStroke.
// See THIRD_PARTY_NOTICES.md (Mozilla Foundation, Apache-2.0).
function prepareStroke(path: PdfEvaluatedPath, scale: number, thinLineMode?: RenderToPngOptions["thinLineMode"], verticalScale = scale) {
  const matrix: [number, number, number, number, number, number] = path.strokeMatrix
    ? [...path.strokeMatrix] : [1, 0, 0, 1, 0, 0];
  const [a, b, c, d] = matrix;
  const area = Math.abs(a * d - b * c) * scale * verticalScale;
  if (!(area > 0) || !Number.isFinite(area)) return undefined;
  const normX = scale === verticalScale ? Math.hypot(a, b) * scale : Math.hypot(a * scale, b * verticalScale);
  const normY = scale === verticalScale ? Math.hypot(c, d) * scale : Math.hypot(c * scale, d * verticalScale);
  // Explicit none preserves nonzero subpixel widths; zero-width hairlines
  // still cover a device pixel. Unspecified mode keeps the PDF.js default.
  let width = path.strokeWidth || 1;
  const scaleX = path.strokeWidth === 0 ? normY / area : thinLineMode === "none" ? 1 : Math.max(1, normY / (width * area));
  const scaleY = path.strokeWidth === 0 ? normX / area : thinLineMode === "none" ? 1 : Math.max(1, normX / (width * area));
  let dashArray = path.dashArray, dashPhase = path.dashPhase ?? 0, storedDashScale = 1;
  if (scaleX === scaleY) {
    width *= scaleX;
  } else {
    matrix[0] *= scaleX;
    matrix[1] *= scaleX;
    matrix[2] *= scaleY;
    matrix[3] *= scaleY;
    if (dashArray?.length || path.storedDash?.length) {
      // PDF.js uses the larger correction when minimum thickness changes the
      // two axes differently. This also covers transformed zero-width lines.
      const dashScale = Math.max(scaleX, scaleY);
      dashArray = dashArray?.map(value => value / dashScale);
      storedDashScale /= dashScale;
      dashPhase /= dashScale;
    }
  }
  return { matrix, width, dashArray, dashPhase, storedDashScale };
}

function strokeContourPoints(path: PdfEvaluatedPath, pageHeight: number, scale: number, originX = 0, originY = 0, offsetX = 0, offsetY = 0, images?: RasterImageInput, thinLineMode?: RenderToPngOptions["thinLineMode"], scaleY = scale): Iterable<StrokePoint | undefined | null> {
  const stroke = prepareStroke(path, scale, thinLineMode, scaleY);
  if (!stroke) return [];
  const inverse = inverseStrokeMatrix(stroke.matrix);
  if (!inverse) return [];
  const [a, b, c, d, e, f] = stroke.matrix;
  // The Frobenius norm bounds the largest device stretch, retaining AGG's
  // device-pixel flatness for curves and round caps even under shear.
  const strokeScale = scale === scaleY ? scale * Math.hypot(a, b, c, d) : Math.hypot(a * scale, b * scaleY, c * scale, d * scaleY);
  const project = (x: number, y: number): StrokePoint => [
    (inverse[0]! * x + inverse[2]! * y + inverse[4]!) * strokeScale,
    (inverse[1]! * x + inverse[3]! * y + inverse[5]!) * strokeScale,
  ];
  const toScreen = ([x, y]: StrokePoint): StrokePoint => [
    (a * x / strokeScale + c * y / strokeScale + e - originX) * scale - offsetX,
    (pageHeight + originY - b * x / strokeScale - d * y / strokeScale - f) * scaleY - offsetY,
  ];
  const paths = { [Symbol.iterator]: () => projectStrokeSubpaths(path.segments, pageHeight, scale, project, path.storedSegments, images) };
  if (path.storedDash && !images) throw new TypeError("Stored dash patterns require the asynchronous renderer");
  const dash = path.storedDash ? storedStrokeDash(path.storedDash, stroke.storedDashScale * strokeScale,
    function* (action) { images!.pathRequest = action; yield null; }, images?.signal)
    : stroke.dashArray?.map(value => Math.max(0, value * strokeScale));
  return { *[Symbol.iterator]() {
    for (const point of strokeOutlinePoints(paths, stroke.width * strokeScale, path.lineCap ?? 0, path.lineJoin ?? 0, path.miterLimit ?? 10, dash, stroke.dashPhase * strokeScale)) {
      yield point ? toScreen(point) : point;
    }
  }};
}

function strokeEdges(contours: Iterable<StrokePoint | undefined | null>): Iterable<Edge | undefined> {
  return { *[Symbol.iterator]() {
    let first: StrokePoint | undefined, previous: StrokePoint | undefined, count = 0;
    for (const point of contours) {
      if (point === null) { yield; continue; }
      if (point) {
        if (previous) yield {x0:previous[0], y0:previous[1], x1:point[0], y1:point[1]};
        else first = point;
        previous = point; count++;
      } else {
        if (count > 1) yield {x0:previous![0], y0:previous![1], x1:first![0], y1:first![1]};
        first = previous = undefined; count = 0;
      }
    }
  }};
}

const SUB_OFFSETS_4X4 = [0.125, 0.375, 0.625, 0.875] as const;
/** Keep small paths on the sorted-crossing route. Larger outlines use 64 KiB
 * blocks, spilling to caller storage instead of rebuilding curves per scanline.
 * Linked blocks allow stroke generation to interleave its own allocations. */
function* cacheEdgesSteps(edges: Iterable<Edge | undefined>, storage?: PdfPixelStorage, input?: RasterImageInput): Generator<void, Iterable<Edge | undefined>, void> {
  if (Array.isArray(edges)) return edges;
  const cached: Edge[] = [];
  const capacity = 2047;
  let coordinates: Float64Array | undefined, count = 0, total = 0, first = -1, position = -1;
  function allocate(): number {
    const at = storage!.allocate(65536);
    if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(at + 65536)) throw new RangeError("Invalid edge cache allocation");
    return at;
  }
  function* flush(next: number): Generator<void, void, void> {
    coordinates![0] = next;
    input!.pathRequest = () => storage!.write(position, new Uint8Array(coordinates!.buffer, 0, (count + 1) * 32), input!.signal ? { signal: input!.signal } : undefined);
    yield;
  }
  for (const edge of edges) {
    if (!edge) { yield; continue; }
    if (count === capacity) {
      if (!storage || !input) return edges;
      if (first === -1) first = position = allocate();
      const next = allocate();
      yield* flush(next);
      position = next; count = 0;
    }
    if (!coordinates && count === 128) {
      coordinates = new Float64Array(8192);
      for (let i = 0; i < cached.length; i++) {
        const e = cached[i]!;
        coordinates.set([e.x0, e.y0, e.x1, e.y1], (i + 1) * 4);
      }
      cached.length = 0;
    }
    if (coordinates) coordinates.set([edge.x0, edge.y0, edge.x1, edge.y1], (count + 1) * 4);
    else cached.push(edge);
    total++;
    if (++count % 128 === 0) yield;
  }
  if (!coordinates) return cached;
  if (first !== -1) {
    yield* flush(-1);
    // The writer's scratch is no longer needed. Each iterator owns one block,
    // including nested traversals used for thin-stroke alignment.
    coordinates = undefined;
  }
  return { *[Symbol.iterator]() {
    let at = first, remaining = total;
    const block = coordinates ?? new Float64Array(8192);
    do {
      const length = Math.min(capacity, remaining);
      if (first !== -1) {
        if (!Number.isSafeInteger(at) || at < 0) throw new Error("Invalid edge cache block");
        input!.pathRequest = async () => {
          const target = new Uint8Array(block.buffer), size = (length + 1) * 32;
          for (let offset = 0; offset < size; offset += 16384) {
            const count = Math.min(16384, size - offset);
            const bytes = await storage!.read(at + offset, count, input!.signal ? { signal: input!.signal } : undefined);
            if (bytes.length !== count) throw new Error("Incomplete edge cache block");
            target.set(bytes, offset);
          }
        };
        yield;
        at = block[0]!;
      }
      for (let i = 4; i < (length + 1) * 4; i += 4) {
        yield { x0: block[i]!, y0: block[i + 1]!, x1: block[i + 2]!, y1: block[i + 3]! };
      }
      remaining -= length;
    } while (remaining > 0);
  }};
}

/** Retain only edges crossing the next 16 rows. A bounded band usually fits
 * even when a compound outline does not, avoiding curve/stroke replay for each
 * subpixel scanline. Preserve the complex-path crossing order for exact ties. */
function* cacheScanlineBandSteps(edges: Iterable<Edge | undefined>, y: number): Generator<void, Iterable<Edge | undefined>, void> {
  if (Array.isArray(edges)) return edges;
  const band = yield* cacheEdgesSteps({ *[Symbol.iterator]() {
    for (const edge of edges) {
      if (!edge) { yield; continue; }
      if (Math.min(edge.y0, edge.y1) < y + 16 && Math.max(edge.y0, edge.y1) > y) yield edge;
    }
  }});
  return Array.isArray(band) ? { *[Symbol.iterator]() { yield* band; } } : band;
}

/** Resident paths have at most 128 edges and never need to suspend. */
function computeResidentScanlineCounts(edges: readonly Edge[], scanY: number,
  fillRule: "nonzero" | "evenodd", rowCounts: Uint8Array, columns: number, intersections: Float64Array, sampleOffset = 0, rows = 1, sampleColumns = 4): void {
  // Vertical bands share crossings at all four sample heights. Accumulate
  // their weight here instead of traversing the coverage buffer a second time.
  const samples = columns * sampleColumns;
  // Preserve the original small-path threshold and crossing order even when
  // larger outlines are cached. Stable sorting keeps coincident crossings
  // in path order, including inclusive interval ends.
  let count = 0;
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!;
    if (rows === 4 || (edge.y0 <= scanY && edge.y1 > scanY) || (edge.y1 <= scanY && edge.y0 > scanY)) {
      // Vertical edges need no interpolation even in mixed or partial bands.
      // Keep the arithmetic path for nonfinite coordinates, which can yield NaN.
      const x = rows === 4 || (edge.x1 - edge.x0 === 0 && Number.isFinite(edge.y0))
        ? edge.x0 : edge.x0 + ((scanY - edge.y0) / (edge.y1 - edge.y0)) * (edge.x1 - edge.x0);
      let at = count;
      while (at && x < intersections[(at - 1) * 2]!) {
        intersections[at * 2] = intersections[(at - 1) * 2]!;
        intersections[at * 2 + 1] = intersections[(at - 1) * 2 + 1]!;
        at--;
      }
      intersections[at * 2] = x;
      intersections[at * 2 + 1] = edge.y0 < edge.y1 ? 1 : -1;
      count++;
    }
  }
  let value = 0, start = 0;
  for (let at = 0; at < count; at++) {
    const x = intersections[at * 2]!, before = value;
    value = fillRule === "evenodd" ? 1 - value : value + intersections[at * 2 + 1]!;
    if (before === 0 && value !== 0) start = x;
    else if (before !== 0 && value === 0) {
      const first = Math.max(0, Math.ceil((start - 0.5 / sampleColumns) * sampleColumns) - sampleOffset);
      const end = Math.min(samples, Math.floor((x - 0.5 / sampleColumns) * sampleColumns) + 1 - sampleOffset);
      if (first < end) {
        const firstPixel = Math.floor(first / sampleColumns), lastPixel = Math.floor((end - 1) / sampleColumns);
        if (firstPixel === lastPixel) rowCounts[firstPixel] = rowCounts[firstPixel]! + (end - first) * rows;
        else {
          rowCounts[firstPixel] = rowCounts[firstPixel]! + (sampleColumns - first % sampleColumns) * rows;
          // Sorted intervals cannot overlap an interior pixel. Four identical
          // sample rows cover it completely; only their boundary pixels can
          // share coverage with another interval. Short spans cost less inline.
          if (rows === 4 && lastPixel - firstPixel > 32) rowCounts.fill(sampleColumns * rows, firstPixel + 1, lastPixel);
          else for (let pixel = firstPixel + 1; pixel < lastPixel; pixel++) rowCounts[pixel] = rowCounts[pixel]! + sampleColumns * rows;
          rowCounts[lastPixel] = rowCounts[lastPixel]! + (end - lastPixel * sampleColumns) * rows;
        }
      }
    }
  }
}

/** Small cached paths use bounded sorted intersections. Complex paths count
 * crossings left of each sample, then replay exact ties in original edge order.
 * Scratch is bounded independently of path complexity. */
function* computeSubScanlineCountsSteps(edges: Iterable<Edge | undefined>, scanY: number,
  fillRule: "nonzero" | "evenodd", deltas: Float64Array, winding: Float64Array, rowCounts: Uint8Array, sampleOffset = 0, sampleColumns = 4): Generator<void, void, void> {
  const samples = winding.length;
  deltas.fill(0);
  let work = 0;
  for (const edge of edges) {
    if (!edge) { yield; continue; }
    if (++work % 16384 === 0) yield;
    if (!((edge.y0 <= scanY && edge.y1 > scanY) || (edge.y1 <= scanY && edge.y0 > scanY))) continue;
    const x = edge.x0 + ((scanY - edge.y0) / (edge.y1 - edge.y0)) * (edge.x1 - edge.x0);
    const index = Math.max(0, Math.floor((x - 0.5 / sampleColumns) * sampleColumns) + 1 - sampleOffset);
    if (index < samples) deltas[index] = deltas[index]! + (fillRule === "evenodd" || edge.y0 < edge.y1 ? 1 : -1);
  }
  let value = 0;
  for (let index = 0; index < samples; index++) {
    value += deltas[index]!; winding[index] = value;
    if (fillRule === "evenodd" ? value % 2 !== 0 : value !== 0) rowCounts[Math.floor(index / sampleColumns)] = rowCounts[Math.floor(index / sampleColumns)]! + 1;
  }
  for (const edge of edges) {
    if (!edge) { yield; continue; }
    if (++work % 16384 === 0) yield;
    if (!((edge.y0 <= scanY && edge.y1 > scanY) || (edge.y1 <= scanY && edge.y0 > scanY))) continue;
    const x = edge.x0 + ((scanY - edge.y0) / (edge.y1 - edge.y0)) * (edge.x1 - edge.x0);
    const index = (x - 0.5 / sampleColumns) * sampleColumns - sampleOffset;
    if (!Number.isInteger(index) || index < 0 || index >= samples) continue;
    const before = winding[index]!;
    if (fillRule === "evenodd" ? before % 2 === 0 : before === 0) rowCounts[Math.floor(index / sampleColumns)] = rowCounts[Math.floor(index / sampleColumns)]! + 1;
    winding[index] = before + (fillRule === "evenodd" || edge.y0 < edge.y1 ? 1 : -1);
  }
}

/** Composite one bounded row outside the resumable geometry traversal. */
function blendScanline(rgba: Uint8Array, width: number, height: number, py: number, startColumn: number, endColumn: number,
  rowCounts: Uint8Array, color: PdfRgbColor, alpha: number, antialias: boolean,
  blendMode: string | undefined, clipMask: Uint8Array | undefined, groupAlpha: Float32Array | undefined,
  solid: number[] | undefined, whiteCoverage: number[], normal: boolean, samples: number): void {
  const red = color.r;
  const green = color.g;
  const blue = color.b;
  const gray = red === green && red === blue;
  const white = normal && gray;
  for (let px = startColumn; px <= endColumn; px++) {
    const count = rowCounts[px - startColumn]!;
    if (count > 0) {
      const index = (py * width + px) * 4;
      if (solid && (antialias ? count === samples : count >= samples / 2) && rgba[index + 3] === 255 &&
          (!clipMask || clipMask[clipMask.length === width * height ? index / 4 : index + 3] === 255)) {
        rgba[index] = solid[0]!; rgba[index + 1] = solid[1]!; rgba[index + 2] = solid[2]!;
      } else if (white && count <= samples && rgba[index] === 255 && rgba[index + 1] === 255 &&
          rgba[index + 2] === 255 && rgba[index + 3] === 255 &&
          (!clipMask || clipMask[clipMask.length === width * height ? index / 4 : index + 3] === 255)) {
        // Reuse the paint's 17 gray-over-white coverage levels. Solid
        // replacement above does not need to inspect the RGB background.
        let channel = whiteCoverage[count];
        if (channel === undefined) {
          const opacity = (antialias ? count / samples : count >= samples / 2 ? 1 : 0) * alpha;
          if (opacity <= 0) continue;
          const a = opacity >= 1 ? 1 : opacity;
          channel = Math.round((red * a + (1 - a)) * 255);
          whiteCoverage[count] = channel;
        }
        rgba[index] = rgba[index + 1] = rgba[index + 2] = channel;
      } else {
        const cov = antialias ? count / samples : count >= samples / 2 ? 1 : 0;
        if (normal && rgba[index + 3] === 255) {
          const opacity = cov * alpha;
          if (opacity <= 0) continue;
          const a = (opacity >= 1 ? 1 : opacity) * (clipMask
            ? clipMask[clipMask.length === width * height ? index / 4 : index + 3]! / 255 : 1);
          // Keep blendPixel's exact arithmetic and rounding. Paint normalization
          // and blend-mode checks are shared by the row's opaque destinations.
          const channel = Math.round((red * a + rgba[index]! / 255 * (1 - a)) * 255);
          if (gray && rgba[index] === rgba[index + 1] && rgba[index] === rgba[index + 2]) {
            rgba[index + 1] = rgba[index + 2] = channel;
          } else {
            rgba[index + 1] = Math.round((green * a + rgba[index + 1]! / 255 * (1 - a)) * 255);
            rgba[index + 2] = Math.round((blue * a + rgba[index + 2]! / 255 * (1 - a)) * 255);
          }
          rgba[index] = channel;
        } else blendPixel(rgba, width, height, px, py, color, cov * alpha, blendMode, clipMask, groupAlpha);
      }
    }
  }
}

/** Keep stem matching out of the scanline loop's resumable state. */
function* alignStrokeEdgesSteps(edges: Iterable<Edge | undefined>, thinStrokeWidths: readonly [number, number] | undefined,
  thinLineShape: number | undefined, alignGlyphStems: boolean, alignSolidStrokes: boolean): Generator<void, Iterable<Edge | undefined>, void> {
  const outline = edges;
  // Unhinted embedded glyphs can have stems thinner than half a pixel.
  // Before binary text coverage, keep opposing axis-aligned stem edges at
  // least one pixel apart, just as for thin stroked paths. Antialiased text
  // retains its original outline and coverage.
  // Cache coordinates, not the complete outline. Replaying on eviction keeps
  // correction independent of path size, including stored/streamed geometry.
  const xs = new Map<number, number>(), ys = new Map<number, number>();
  let comparisons = 0;
  function* align(value: number, horizontal: boolean): Generator<undefined, number, void> {
    const strokeWidth = thinStrokeWidths?.[horizontal ? 1 : 0] ?? 1;
    if (!alignGlyphStems && strokeWidth >= 1) return value;
    const outlineWidth = alignSolidStrokes ? Math.max(1, strokeWidth) : strokeWidth;
    const positions = horizontal ? ys : xs;
    const cached = positions.get(value);
    if (cached !== undefined) return cached;
    let aligned = value;
    search: for (const a of outline) {
      if (!a) { yield; continue; }
      if (++comparisons % 16384 === 0) yield;
      const position = horizontal ? a.y0 : a.x0;
      if (Math.abs(value - position) > strokeWidth + 1e-7 ||
          (thinLineShape === undefined && Math.abs(value - position) >= 1e-7) ||
          Math.abs(position - (horizontal ? a.y1 : a.x1)) > 1e-7) continue;
      const start = horizontal ? a.x0 : a.y0, end = horizontal ? a.x1 : a.y1;
      for (const b of outline) {
        if (!b) { yield; continue; }
        if (++comparisons % 16384 === 0) yield;
        const other = horizontal ? b.y0 : b.x0;
        const separation = Math.abs(position - other);
        if (Math.abs(other - (horizontal ? b.y1 : b.x1)) > 1e-7 ||
            (alignGlyphStems ? separation < 1e-7 || separation >= 1 : Math.abs(separation - outlineWidth) > 1e-7)) continue;
        const otherStart = horizontal ? b.x0 : b.y0, otherEnd = horizontal ? b.x1 : b.y1;
        if ((end - start) * (otherEnd - otherStart) >= 0 ||
            Math.max(Math.min(start, end), Math.min(otherStart, otherEnd)) >= Math.min(Math.max(start, end), Math.max(otherStart, otherEnd))) continue;
        // Poppler keeps at least one device pixel between opposing stroke
        // edges, including the inner/outer contours of a closed border.
        const lower = Math.min(position, other), upper = Math.max(position, other);
        if (value < lower - 1e-7 || value > upper + 1e-7) continue;
        // Solid outlines are already widened. Recover the original lower edge
        // before rounding so widening does not select the neighboring pixel.
        const inset = (outlineWidth - strokeWidth) / 2;
        // Window translation can put a half-pixel boundary a few ULPs below
        // its full-page value. Use the edge-matching tolerance when rounding.
        const adjustedLower = Math.round(lower + inset + 1e-7), adjustedUpper = Math.max(adjustedLower + 1, Math.round(upper - inset + 1e-7));
        // Keep round-cap vertices inside the adjusted stroke bounds too.
        aligned = thinLineShape === undefined
          ? position < other ? adjustedLower : adjustedUpper
          : adjustedLower + (value - lower) / (upper - lower) * (adjustedUpper - adjustedLower);
        break search;
      }
    }
    if (positions.size === 1024) positions.delete(positions.keys().next().value!);
    positions.set(value, aligned);
    return aligned;
  }
  return yield* cacheEdgesSteps({ *[Symbol.iterator]() {
    for (const edge of outline) {
      if (!edge) { yield; continue; }
      yield {
        x0: yield* align(edge.x0, false), x1: yield* align(edge.x1, false),
        y0: yield* align(edge.y0, true), y1: yield* align(edge.y1, true),
      };
    }
  }});
}

interface ScanlineScratch {
  whiteCoverage?: number[];
  intersections?: Float64Array;
  rowCounts?: Uint8Array;
}

function *fillEdgesScanlineSteps(
  rgba: Uint8Array,
  width: number,
  height: number,
  scratch: ScanlineScratch,
  edges: Iterable<Edge | undefined>,
  color: PdfRgbColor,
  alpha = 1,
  fillRule: "nonzero" | "evenodd" = "nonzero",
  clipScreen?: readonly [number, number, number, number],
  antialias = true,
  blendMode?: string,
  clipMask?: Uint8Array,
  groupAlpha?: Float32Array,
  thinStrokeWidths?: readonly [number, number],
  thinLineShape?: number,
  degenerateEdges?: Iterable<Edge | undefined>,
  alignGlyphStems = false,
  sampleColumns = 4, sampleRows = 4, alignSolidStrokes = false
): Generator<void, void, void> {
  if (degenerateEdges && !Array.isArray(degenerateEdges)) degenerateEdges = yield* cacheEdgesSteps(degenerateEdges);
  if (alignGlyphStems || (thinStrokeWidths && !(thinStrokeWidths[0] >= 1 && thinStrokeWidths[1] >= 1)))
    edges = yield* alignStrokeEdgesSteps(edges, thinStrokeWidths, thinLineShape, alignGlyphStems, alignSolidStrokes);
  const resident = Array.isArray(edges) ? edges : undefined;
  let nonHorizontal = 0;
  let work = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity, maxX = -Infinity;
  for (const e of edges) {
    if (!e) { yield; continue; }
    if (++work % 16384 === 0) yield;
    minX = Math.min(minX, e.x0, e.x1);
    maxX = Math.max(maxX, e.x0, e.x1);
    if (e.y0 < minY) minY = e.y0;
    if (e.y1 < minY) minY = e.y1;
    if (e.y0 > maxY) maxY = e.y0;
    if (e.y1 > maxY) maxY = e.y1;
    if (resident && e.y0 !== e.y1) resident[nonHorizontal++] = e;
  }
  // Bounds and collapsed fills retain horizontal geometry, but horizontal
  // edges cannot cross a scanline. Compact the owned cache before band scans.
  if (resident) resident.length = nonHorizontal;
  // Splash applies shape opacity only when the complete adjusted outline
  // occupies one device row or column, never separately to compound subpaths.
  if (antialias && thinLineShape !== undefined &&
      (Math.floor(minX) === Math.ceil(maxX) - 1 || Math.floor(minY) === Math.ceil(maxY) - 1)) {
    alpha *= thinLineShape;
  }
  const clipMinX = clipScreen ? Math.max(0, Math.floor(clipScreen[0])) : 0;
  const clipMinY = clipScreen ? Math.max(0, Math.floor(clipScreen[1])) : 0;
  const clipMaxX = clipScreen ? Math.min(width - 1, Math.ceil(clipScreen[2]) - 1) : width - 1;
  const clipMaxY = clipScreen ? Math.min(height - 1, Math.ceil(clipScreen[3]) - 1) : height - 1;
  const startRow = Math.max(clipMinY, Math.floor(minY));
  const reuseCoverage = !degenerateEdges || (Array.isArray(degenerateEdges) && degenerateEdges.length === 0);
  // Ordinary samples lie strictly inside their pixel row. The row at ceil(maxY)
  // cannot intersect the outline; collapsed fills can still paint that boundary.
  const endRow = Math.min(clipMaxY, Math.ceil(maxY) - (reuseCoverage ? 1 : 0));
  const startColumn = Math.max(clipMinX, Math.floor(minX));
  const endColumn = Math.min(clipMaxX, Math.floor(maxX));
  if (startRow > endRow || startColumn > endColumn) return;

  // Keep absolute subpixel arithmetic (including inclusive crossing ties), but
  // allocate and scan only columns the outline can paint.
  const columns = endColumn - startColumn + 1;
  // Normalize once for the entire paint, including partially covered rows.
  color = { ...color, r: Math.min(1, Math.max(0, color.r)),
    g: Math.min(1, Math.max(0, color.g)), b: Math.min(1, Math.max(0, color.b)) };
  // Full coverage over an opaque destination replaces its RGB directly.
  // Convert the fixed paint once; partial coverage and compositing retain the
  // exact blend arithmetic below.
  const solid = !inkSurfaces.has(rgba) && alpha >= 1 && !groupAlpha &&
    (!blendMode || blendMode === "Normal" || blendMode === "Compatible")
    ? [Math.round(color.r * 255), Math.round(color.g * 255), Math.round(color.b * 255)]
    : undefined;
  // Opacity and blend mode are constant across every scanline of this paint.
  const normal = !inkSurfaces.has(rgba) && !groupAlpha && Number.isFinite(alpha) &&
    (!blendMode || blendMode === "Normal" || blendMode === "Compatible");
  if (!scratch.rowCounts || scratch.rowCounts.length < columns) scratch.rowCounts = new Uint8Array(columns);
  const rowCounts = scratch.rowCounts;
  const whiteCoverage = scratch.whiteCoverage ??= [];
  whiteCoverage.length = 0;
  let intersections: Float64Array | undefined;
  if (resident && resident.length <= 128) {
    const length = resident.length * 2;
    if (!scratch.intersections || scratch.intersections.length < length) scratch.intersections = new Float64Array(length);
    intersections = scratch.intersections;
  }
  const deltas = intersections ? undefined : new Float64Array(columns * sampleColumns);
  const winding = intersections ? undefined : new Float64Array(columns * sampleColumns);
  const active: Edge[] | undefined = intersections ? [] : undefined;
  let band = edges;
  let verticalBand = false, bandEnd = startRow;
  for (let py = startRow; py <= endRow; py++) {
    if (++work % 256 === 0) yield;
    if (!resident && (py - startRow) % 16 === 0) band = yield* cacheScanlineBandSteps(edges, py);
    // Resident paths have at most 128 edges. Ordinary bands cover four rows;
    // vertical crossings stay unchanged until an edge starts or ends.
    const updateBand = py >= bandEnd;
    if (active && updateBand) {
      // Overwrite existing slots before trimming; clearing first discards the
      // backing store on every band even when its crossings stay the same.
      let activeCount = 0;
      verticalBand = sampleRows === 4;
      bandEnd = py + 4;
      let stableEnd = Infinity;
      for (let i = 0; i < resident!.length; i++) {
        const edge = resident![i]!;
        // Test membership before ordering endpoints: expired edges need no
        // reuse boundary, and sloped bands need only their active crossings.
        if ((edge.y0 <= py + 4 - 0.5 / sampleRows && edge.y1 > py + 0.5 / sampleRows) ||
            (edge.y1 <= py + 4 - 0.5 / sampleRows && edge.y0 > py + 0.5 / sampleRows)) {
          active[activeCount++] = edge;
          if (!verticalBand) continue;
          if (edge.x0 !== edge.x1 || !((edge.y0 <= py + 0.5 / sampleRows && edge.y1 > py + 4 - 0.5 / sampleRows) ||
              (edge.y1 <= py + 0.5 / sampleRows && edge.y0 > py + 4 - 0.5 / sampleRows))) verticalBand = false;
          if (verticalBand) stableEnd = Math.min(stableEnd, Math.ceil(Math.max(edge.y0, edge.y1) - 0.875));
        } else if (verticalBand && edge.y0 > py + 4 - 0.5 / sampleRows && edge.y1 > py + 4 - 0.5 / sampleRows) {
          stableEnd = Math.min(stableEnd, Math.ceil(Math.min(edge.y0, edge.y1) - 0.875));
        }
      }
      if (verticalBand) bandEnd = stableEnd;
      active.length = activeCount;
      band = active;
    }
    // Disconnected contours can leave whole bands empty. Collapsed edges still
    // contribute faint coverage, so only ordinary fills may skip these rows.
    if (active?.length === 0 && reuseCoverage) continue;
    // Collapsed geometry changes coverage below, so it must start from a fresh row.
    if (!verticalBand || !reuseCoverage || updateBand) {
      rowCounts.fill(0, 0, columns);
      for (let si = 0; si < (verticalBand ? 1 : sampleRows); si++) {
        if (intersections) computeResidentScanlineCounts(active!, py + (si + 0.5) / sampleRows, fillRule, rowCounts, columns, intersections, startColumn * sampleColumns, verticalBand ? 4 : 1, sampleColumns);
        else yield* computeSubScanlineCountsSteps(band, py + (si + 0.5) / sampleRows, fillRule, deltas!, winding!, rowCounts, startColumn * sampleColumns, sampleColumns);
      }
    }
    // Splash retains faint coverage for collapsed axis-aligned fill subpaths. Apply it to
    // paint only (never clips), and union it with ordinary fill coverage so
    // overlapping subpaths do not composite the same paint more than once.
    if (!reuseCoverage && degenerateEdges) for (const edge of degenerateEdges) {
      if (!edge) { yield; continue; }
      if (++work % 16384 === 0) yield;
      const lowY = Math.min(edge.y0, edge.y1), highY = Math.max(edge.y0, edge.y1);
      if (py < Math.floor(lowY) || py > Math.floor(highY)) continue;
      const left = Math.min(edge.x0, edge.x1), right = Math.max(edge.x0, edge.x1);
      for (let px = Math.max(startColumn, Math.floor(left)); px <= Math.min(endColumn, Math.floor(right)); px++) {
        rowCounts[px - startColumn] = Math.max(rowCounts[px - startColumn]!, antialias ? sampleColumns * sampleRows / 8 : sampleColumns * sampleRows);
      }
    }
    blendScanline(rgba, width, height, py, startColumn, endColumn, rowCounts, color, alpha, antialias, blendMode, clipMask, groupAlpha, solid, whiteCoverage, normal, sampleColumns * sampleRows);
  }
}

function *fillMaskScanline4x4Steps(
  mask: Uint8Array,
  width: number,
  height: number,
  scratch: ScanlineScratch,
  edges: Iterable<Edge | undefined>,
  fillRule: "nonzero" | "evenodd" = "nonzero",
  intersect = false,
  imageRectangleCoverage = false
): Generator<void, void, void> {
  edges = yield* cacheEdgesSteps(edges);
  let work = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity, maxX = -Infinity;
  for (const e of edges) {
    if (!e) { yield; continue; }
    if (++work % 16384 === 0) yield;
    minX = Math.min(minX, e.x0, e.x1);
    maxX = Math.max(maxX, e.x0, e.x1);
    if (e.y0 < minY) minY = e.y0;
    if (e.y1 < minY) minY = e.y1;
    if (e.y0 > maxY) maxY = e.y0;
    if (e.y1 > maxY) maxY = e.y1;
  }
  const startRow = Math.max(0, Math.floor(minY));
  const endRow = Math.min(height - 1, Math.ceil(maxY));
  const startColumn = Math.max(0, Math.floor(minX));
  const endColumn = Math.min(width - 1, Math.floor(maxX));
  if (startRow > endRow || startColumn > endColumn) { mask.fill(0); return; }
  if (!intersect) {
    mask.fill(0);
  } else {
    if (startRow > 0) mask.fill(0, 0, startRow * width);
    if (endRow + 1 < height) mask.fill(0, (endRow + 1) * width, height * width);
  }
  // A closed four-sided axis-aligned contour has one interval per sample.
  // Preserve inclusive x crossings and half-open y crossings, but fill the
  // interior in bulk instead of sorting and counting every covered subpixel.
  if (Array.isArray(edges) && edges.length === 4 &&
    Number.isFinite(minX) && Number.isFinite(maxX) && Number.isFinite(minY) && Number.isFinite(maxY) &&
    edges.every((edge: Edge, index: number) => {
    const next = edges[(index + 1) % 4] as Edge;
    return edge.x1 === next.x0 && edge.y1 === next.y0 &&
      (edge.x0 === edge.x1 ? edge.y0 !== edge.y1 && next.y0 === next.y1
        : edge.y0 === edge.y1 && next.x0 === next.x1);
  })) {
    if (imageRectangleCoverage) {
      const left = Math.max(0, Math.floor(minX)), right = Math.min(width, Math.ceil(maxX));
      for (let py = startRow; py <= endRow; py++) {
        if (++work % 256 === 0) yield;
        const base = py * width;
        if (py >= Math.ceil(maxY)) mask.fill(0, base, base + width);
        else if (intersect) {
          mask.fill(0, base, base + left);
          mask.fill(0, base + right, base + width);
        } else mask.fill(255, base + left, base + right);
      }
      return;
    }
    const first = Math.max(0, Math.ceil((minX - 0.125) * 4));
    const end = Math.min(width * 4, Math.floor((maxX - 0.125) * 4) + 1);
    if (first >= end) { mask.fill(0); return; }
    const left = Math.floor(first / 4), right = Math.ceil(end / 4) - 1;
    for (let py = startRow; py <= endRow; py++) {
      if (++work % 256 === 0) yield;
      let rows = 0;
      for (const offset of SUB_OFFSETS_4X4) if (py + offset >= minY && py + offset < maxY) rows++;
      const base = py * width, coverage = Math.round(rows / 4 * 255);
      if (intersect) {
        mask.fill(0, base, base + left);
        mask.fill(0, base + right + 1, base + width);
        if (coverage !== 255) for (let px = left + 1; px < right; px++) {
          mask[base + px] = Math.round(mask[base + px]! * coverage / 255);
        }
      } else mask.fill(coverage, base + left + 1, base + right);
      for (const px of left === right ? [left] : [left, right]) {
        const columns = Math.min(end, (px + 1) * 4) - Math.max(first, px * 4);
        const alpha = Math.round(columns * rows / 16 * 255);
        mask[base + px] = intersect ? Math.round(mask[base + px]! * alpha / 255) : alpha;
      }
    }
    return;
  }
  const columns = endColumn - startColumn + 1;
  if (!scratch.rowCounts || scratch.rowCounts.length < columns) scratch.rowCounts = new Uint8Array(columns);
  const rowCounts = scratch.rowCounts;
  let intersections: Float64Array | undefined;
  if (Array.isArray(edges) && edges.length <= 128) {
    const length = edges.length * 2;
    if (!scratch.intersections || scratch.intersections.length < length) scratch.intersections = new Float64Array(length);
    intersections = scratch.intersections;
  }
  const deltas = intersections ? undefined : new Float64Array(columns * 4);
  const winding = intersections ? undefined : new Float64Array(columns * 4);
  const active: Edge[] | undefined = intersections ? [] : undefined;
  let band = edges;
  for (let py = startRow; py <= endRow; py++) {
    if (++work % 256 === 0) yield;
    if (!Array.isArray(edges) && (py - startRow) % 16 === 0) band = yield* cacheScanlineBandSteps(edges, py);
    // Resident paths have at most 128 edges. Reject edges outside four rows
    // once per band, preserving crossing order and exact per-sample arithmetic below.
    if (active && (py - startRow) % 4 === 0) {
      let activeCount = 0;
      for (let i = 0; i < (edges as Edge[]).length; i++) {
        const edge = (edges as Edge[])[i]!;
        if ((edge.y0 <= py + 3.875 && edge.y1 > py + 0.125) ||
            (edge.y1 <= py + 3.875 && edge.y0 > py + 0.125)) active[activeCount++] = edge;
      }
      active.length = activeCount;
      band = active;
    }
    rowCounts.fill(0, 0, columns);
    for (let si = 0; si < 4; si++) {
      if (intersections) computeResidentScanlineCounts(active!, py + SUB_OFFSETS_4X4[si]!, fillRule, rowCounts, columns, intersections, startColumn * 4);
      else yield* computeSubScanlineCountsSteps(band, py + SUB_OFFSETS_4X4[si]!, fillRule, deltas!, winding!, rowCounts, startColumn * 4);
    }
    const rowBase = py * width;
    if (!intersect) {
      for (let px = startColumn; px <= endColumn; px++) {
        const count = rowCounts[px - startColumn]!;
        if (count > 0) {
          mask[rowBase + px] = Math.round((count / 16) * 255);
        }
      }
    } else {
      mask.fill(0, rowBase, rowBase + startColumn);
      mask.fill(0, rowBase + endColumn + 1, rowBase + width);
      for (let px = startColumn; px <= endColumn; px++) {
        const count = rowCounts[px - startColumn]!;
        mask[rowBase + px] = count > 0 ? Math.round((mask[rowBase + px]! * Math.round((count / 16) * 255)) / 255) : 0;
      }
    }
  }
}

export function glyphPaint(glyph: PdfPlacedGlyph): PdfEvaluatedPath {
  if (glyph.outline) return { ...glyph.outline, transferMaps: glyph.transferMaps, ...(glyph.clipPaths ? { clipPaths: glyph.clipPaths } : {}) };
  const cp = glyph.unicode.codePointAt(0);
  const outline = cp === undefined ? [] : getStandardFontOutlines(glyph.fontName).getGlyphOutline(cp);
  const [a, b, c, d, e, f] = glyph.matrix;
  const fontSize = glyph.fontSize / (Math.hypot(a, b) || 1);
  const point = (x: number, y: number): [number, number] => [fontSize * (a * x + c * y) + e, fontSize * (b * x + d * y) + f];
  const segments: PdfPathSegment[] = outline.map(seg => {
    if (seg.kind === "move" || seg.kind === "line") {
      const [x, y] = point(seg.x, seg.y); return { kind: seg.kind, x, y };
    }
    if (seg.kind === "cubic") {
      const [x1, y1] = point(seg.x1, seg.y1), [x2, y2] = point(seg.x2, seg.y2), [x, y] = point(seg.x, seg.y);
      return { kind: "cubic", x1, y1, x2, y2, x, y };
    }
    return seg;
  });
  const mode = glyph.renderMode ?? 0;
  return {
    transferMaps: glyph.transferMaps,
    segments, strokeWidth: mode === 1 || mode === 2 ? 1 : 0,
    ...(mode !== 1 ? { fillColor: glyph.color } : {}),
    ...(mode === 1 || mode === 2 ? { strokeColor: glyph.color } : {}),
    ...(glyph.clipPaths ? { clipPaths: glyph.clipPaths } : {}),
    ...(glyph.clipRect ? { clipRect: glyph.clipRect } : {}),
    ...(glyph.blendMode ? { blendMode: glyph.blendMode } : {}),
  };
}

function transferColor(color: PdfRgbColor, maps: readonly Uint8Array[] | undefined): PdfRgbColor {
  if (!maps) return color;
  return { r: maps[0]![Math.round(color.r * 255)]! / 255,
    g: maps[1]![Math.round(color.g * 255)]! / 255,
    b: maps[2]![Math.round(color.b * 255)]! / 255 };
}

// Keep manually constructed legacy display lists renderable.
function paintOperations(displayList: PdfDisplayList): readonly PdfPaintOperation[] {
  return displayList.operations ?? [
    ...displayList.paths.map(value => ({ kind: "path" as const, value })),
    ...displayList.images.map(value => ({ kind: "image" as const, value })),
    ...displayList.glyphs.map(value => ({ kind: "glyph" as const, value })),
  ];
}

// PDF.js _prepareSMaskCanvas/_bakeSMaskCanvas: composite the group's backdrop
// before converting luminosity, then apply the 256-entry transfer function.
function *renderSoftMaskSteps(mask: PdfSoftMask, displayList: PdfDisplayList, scale: number, window?: PdfCropRect, images?: RasterImageInput, cairoSolidColors?: boolean, scaleY = scale): Generator<void, RgbaBitmap, void> {
  const bitmap = (yield* renderDisplayListLayerSteps({
    ...displayList, rotation: 0, glyphs: [], paths: [], images: [], operations: mask.operations,
  }, { scale, transparent: true, cairoSolidColors }, scale, undefined, window, undefined, images, mask.storedOperations, false, false, scaleY));
  yield* applySoftMaskPixelsSteps(mask, bitmap, displayList, scale, window, scaleY);
  return bitmap;
}

function *applySoftMaskPixelsSteps(mask: PdfSoftMask, bitmap: RgbaBitmap, page: Pick<PdfDisplayList, "height" | "origin">, scale: number, window?: PdfCropRect, scaleY = scale): Generator<void, void, void> {
  const { data, width } = bitmap;
  const [originX, originY] = page.origin ?? [0, 0];
  const bounds = mask.bounds;
  const outsideAlpha = Math.round(pdfLum(mask.backdrop.r * 255, mask.backdrop.g * 255, mask.backdrop.b * 255));
  let work = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (++work % 16384 === 0) yield;
    let value = data[i + 3]!;
    if (mask.subtype === "Luminosity") {
      const alpha = value / 255;
      const r = Math.round(data[i]! * alpha + mask.backdrop.r * 255 * (1 - alpha));
      const g = Math.round(data[i + 1]! * alpha + mask.backdrop.g * 255 * (1 - alpha));
      const b = Math.round(data[i + 2]! * alpha + mask.backdrop.b * 255 * (1 - alpha));
      value = Math.round(pdfLum(r, g, b));
    }
    value = mask.transferMap?.[value] ?? value;
    // Poppler uses the backdrop directly outside an Alpha group; TR applies
    // only to pixels in the group. Unpainted pixels inside still have alpha 0.
    if (mask.subtype === "Alpha" && bounds) {
      const pixel = i / 4;
      const x = originX + ((window?.x ?? 0) + pixel % width + 0.5) / scale;
      const y = originY + page.height - ((window?.y ?? 0) + Math.floor(pixel / width) + 0.5) / scaleY;
      if (x < bounds[0] || x >= bounds[2] || y < bounds[1] || y >= bounds[3]) value = outsideAlpha;
    }
    data[i] = data[i + 1] = data[i + 2] = 0;
    data[i + 3] = value;
  }
}

// PDF.js Page.view: visible bounds are the normalized CropBox/MediaBox
// intersection. An empty or malformed crop falls back to the full media box.
export function getDisplayListCropBox(list: Pick<PdfDisplayList, "width" | "height" | "cropBox">): [number, number, number, number] {
  const full: [number, number, number, number] = [0, 0, list.width, list.height];
  const box = list.cropBox;
  if (!box || !box.every(Number.isFinite)) return full;
  const x0 = Math.max(0, Math.min(box[0], box[2]));
  const y0 = Math.max(0, Math.min(box[1], box[3]));
  const x1 = Math.min(list.width, Math.max(box[0], box[2]));
  const y1 = Math.min(list.height, Math.max(box[1], box[3]));
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : full;
}

function hasCompositingEffects(operations: readonly PdfPaintOperation[], includeSoftMasks = false): boolean {
  return operations.some(operation => !!(operationEffects(operation) & (includeSoftMasks ? 3 : 1)));
}

// PDFBox PageDrawer: inner blends in a non-isolated group see its parent.
// Normal-only groups can use transparent intermediates without a backdrop.
function needsGroupBackdrop(group: PdfPaintGroup): boolean {
  return group.isolated === false && (!!(group.storedOperations && (group.storedOperations.effects & 3)) || hasCompositingEffects(group.operations, true));
}

function containsBackdropGroup(operations: readonly PdfPaintOperation[]): boolean {
  return operations.some(operation => !!(operationEffects(operation) & 4));
}

type RetainedImageSampler = Awaited<ReturnType<typeof prepareRetainedImageSampler>>;
/** One sampler (16 KiB of pixel cache) shared by sequential page windows. */
export interface RetainedImageSamplerCache {
  current?: { image: PdfEvaluatedImage; widthScale: number; heightScale: number; sampler: RetainedImageSampler };
}
interface RasterImageInput {
  signal?: AbortSignal | undefined;
  pathRequest?: (() => Promise<void>) | undefined;
  request?: {kind:"prepare";image:PdfEvaluatedImage;widthScale:number;heightScale:number} | {kind:"sample";sampler:RetainedImageSampler;u:number;v:number;smooth:boolean | "splash" | SplashImageArea;out:Float64Array} | undefined;
  sampler?: RetainedImageSampler | undefined;
}
interface RasterOperationInput {
  windowScratch?: { rgba?: Uint8Array } | undefined;
  requested: boolean;
  next: IteratorResult<PdfPaintOperation> | undefined;
  compositing: boolean;
}

// Cairo creates solid patterns from Poppler's 16.16 components and uses
// the high byte of the rounded 16-bit pattern color.
function cairoComponent(value: number): number {
  let component = Math.max(0, Math.min(1, value));
  if (component > 0 && component < 1 && Number.isInteger(component * 65536)) {
    // At fixed-point boundaries Poppler's digit-by-digit decimal parsing
    // can land just below the value returned by Number().
    const digits = String(component).slice(2);
    component = 0;
    let scale = 0.1;
    for (const digit of digits) {
      component += Number(digit) * scale;
      scale *= 0.1;
    }
  }
  return (Math.round(Math.floor(component * 65536) * 65535 / 65536) >>> 8) / 255;
}

function cairoColor(color: PdfRgbColor): PdfRgbColor {
  return { r: cairoComponent(color.r), g: cairoComponent(color.g), b: cairoComponent(color.b) };
}

function splashImageEdge(value: number, reversed: boolean, origin: number): number {
  // DPI round trips can put an integral endpoint a few ULPs below its pixel.
  const nearest = Math.round(value);
  if (Math.abs(value - nearest) <= 4 * Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(origin))) value = nearest;
  // The driver reverses pixel indices with extent - 1 - index. Quantize on
  // the final axis so an inclusive integral endpoint stays on that endpoint.
  return reversed ? Math.ceil(value) - 1 : Math.floor(value);
}

/** Image sampling has its own resumable loop so path-only pages do not compile
 * the per-pixel image branches in the frequently resumed layer renderer. */
function* paintImageSteps(bitmap: RgbaBitmap, img: PdfEvaluatedImage,
  page: Pick<PdfDisplayList, "height" | "origin" | "rotation">, scale: number, window: PdfCropRect | undefined,
  images: RasterImageInput | undefined, clipMask: Uint8Array | undefined,
  groupAlpha: Float32Array | undefined, splashImageSampling: boolean, work: number, scaleY = scale): Generator<void, number, void> {
  const { data: rgba, width, height } = bitmap;
  const [originX, originY] = page.origin ?? [0, 0], pageTop = originY + page.height;
  const offsetX = window?.x ?? 0, offsetY = window?.y ?? 0;
  if (!img.decodedRgba && !img.storedRgba) return work;
  if (img.storedRgba && !images) throw new Error("Stored PDF pixels require the asynchronous raster driver");
  const [a, b, c, d, e, f] = img.matrix;
  const det = a * d - b * c;
  if (Math.abs(det) <= 1e-8) return work;
  const cornersPdfX = [e, a + e, a + c + e, c + e];
  const cornersPdfY = [f, b + f, b + d + f, d + f];
  const cornersPx = cornersPdfX.map(cx => (cx - originX) * scale - offsetX);
  const cornersPy = cornersPdfY.map(cy => (pageTop - cy) * scaleY - offsetY);
  // Splash paints both endpoint pixels of axis-aligned images, including
  // fractional edges whose pixel centers lie outside the image rectangle.
  const axisAligned = (b === 0 && c === 0) || (a === 0 && d === 0);
  const inclusiveEdges = splashImageSampling && axisAligned;
  const floorX = inclusiveEdges
    ? (x: number) => splashImageEdge(x, page.rotation === 180 || page.rotation === 270, Math.max(Math.abs(originX * scale), offsetX)) : Math.floor;
  const floorY = inclusiveEdges
    ? (y: number) => splashImageEdge(y, page.rotation === 90 || page.rotation === 180, Math.max(Math.abs(pageTop * scaleY), offsetY)) : Math.floor;
  // Splash axis-aligned images cover every pixel overlapping a rectangular
  // clip. The raster bounds below already enforce that overlap.
  const clipPixelCenters = !inclusiveEdges;
  const clipMinPx = img.clipRect ? Math.floor((img.clipRect[0] - originX) * scale) - offsetX : 0;
  const clipMaxPx = img.clipRect ? Math.ceil((img.clipRect[2] - originX) * scale) - offsetX - 1 : width - 1;
  const clipMinPy = img.clipRect ? Math.floor((pageTop - img.clipRect[3]) * scaleY) - offsetY : 0;
  const clipMaxPy = img.clipRect ? Math.ceil((pageTop - img.clipRect[1]) * scaleY) - offsetY - 1 : height - 1;
  const left = floorX(cornersPx[0]!), top = floorY(cornersPy[3]!);
  const right = floorX(cornersPx[1]!), bottom = floorY(cornersPy[0]!);
  const dx = img.width / (right - left + 1), dy = img.height / (bottom - top + 1);
  const splashAxis = splashImageSampling && a > 0 && d > 0 && b === 0 && c === 0;
  const splash = splashAxis && dx <= 1 && dy <= 1 && dx > 0.25 && dy > 0.25;
  const splashDown = splashAxis && (dx > 1 || dy > 1);
  const minPx = Math.max(0, clipMinPx, floorX(Math.min(...cornersPx)));
  const maxPx = Math.min(width - 1, clipMaxPx, inclusiveEdges ? floorX(Math.max(...cornersPx)) : Math.ceil(Math.max(...cornersPx)) - 1);
  const minPy = Math.max(0, clipMinPy, floorY(Math.min(...cornersPy)));
  const maxPy = Math.min(height - 1, clipMaxPy, inclusiveEdges ? floorY(Math.max(...cornersPy)) : Math.ceil(Math.max(...cornersPy)) - 1);
  if (minPx > maxPx || minPy > maxPy) return work;

  // Measure source-pixel footprints through the inverse transform so that
  // rotations/reflections reduce the appropriate source axis.
  const widthScale = scale === scaleY ? Math.hypot(d, c) * img.width / Math.abs(det * scale) : Math.hypot(d / scale, c / scaleY) * img.width / Math.abs(det);
  const heightScale = scale === scaleY ? Math.hypot(b, a) * img.height / Math.abs(det * scale) : Math.hypot(b / scale, a / scaleY) * img.height / Math.abs(det);
  let sampler: RetainedImageSampler | undefined;
  if (img.storedRgba) {
    images!.request = {kind:"prepare",image:img,widthScale:splashDown ? 1 : widthScale,heightScale:splashDown ? 1 : heightScale}; yield;
    sampler = images!.sampler; images!.sampler = undefined;
  }
  const source = sampler ? undefined : downscaleImage({width:img.width,height:img.height,data:img.decodedRgba!},splashDown ? 1 : widthScale,splashDown ? 1 : heightScale);
  // As in PDF.js getImageSmoothingEnabled, smooth downscaling even when
  // Interpolate is absent. The largest singular value detects enlargement
  // under skew as well as ordinary axis-aligned scaling.
  const ax = a * scale / img.width, ay = b * scaleY / img.width;
  const bx = c * scale / img.height, by = d * scaleY / img.height;
  const s1 = ax * ax + ay * ay, s2 = bx * bx + by * by, cross = ax * bx + ay * by;
  const smooth = Math.fround((s1 + s2 + Math.hypot(s1 - s2, 2 * cross)) / 2) <= 1;
  const sample = new Float64Array(4);

  for (let py = minPy, sy = (minPy - top) * dy; py <= maxPy; py++, sy += dy) {
    if (++work % 16384 === 0) yield;
    const yPdf = pageTop - (py + offsetY + 0.5) / scaleY;
    if (clipPixelCenters && img.clipRect && (yPdf < img.clipRect[1] || yPdf > img.clipRect[3])) continue;
    const dyPdf = yPdf - f;
    for (let px = minPx, sx = (minPx - left) * dx; px <= maxPx; px++, sx += dx) {
      if (++work % 16384 === 0) yield;
      const xPdf = originX + (px + offsetX + 0.5) / scale;
      if (clipPixelCenters && img.clipRect && (xPdf < img.clipRect[0] || xPdf > img.clipRect[2])) continue;
      const dxPdf = xPdf - e;
      let u = (d * dxPdf - c * dyPdf) / det;
      let v = (-b * dxPdf + a * dyPdf) / det;
      if (inclusiveEdges) {
        u = Math.max(0, Math.min(1, u));
        v = Math.max(0, Math.min(1, v));
      } else if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      let area: SplashImageArea | undefined;
      if (splashDown) {
        const [x0, x1] = splashImageRange(px - left, img.width, right - left + 1);
        const [y0, y1] = splashImageRange(py - top, img.height, bottom - top + 1);
        area = [x0, y0, x1, y1];
      }
      if (sampler) {
        images!.request = {kind:"sample",sampler,u:splash ? sx : u,v:splash ? sy : v,smooth:area ?? (splash ? "splash" : smooth),out:sample}; yield;
      } else if (area) {
        yield* sampleSplashAreaSteps(source!, area, sample);
      } else if (splash) {
        sampleSplashImage(source!, sx, sy, sample);
      } else if (smooth) {
        sampleImageLinear(source!, u * source!.width - 0.5, (1 - v) * source!.height - 0.5, sample);
      } else {
        const sx = Math.min(source!.width - 1, Math.max(0, Math.floor(u * source!.width)));
        const sy = Math.min(source!.height - 1, Math.max(0, Math.floor((1 - v) * source!.height)));
        const sIdx = (sy * source!.width + sx) * 4;
        for (let c = 0; c < 4; c++) { if (++work % 16384 === 0) yield; sample[c] = source!.data[sIdx + c]!; }
      }
      blendPixel(
        rgba,
        width,
        height,
        px,
        py,
        {
          r: (img.transferMaps?.[0]?.[Math.round(sample[0]!)] ?? sample[0]!) / 255,
          g: (img.transferMaps?.[1]?.[Math.round(sample[1]!)] ?? sample[1]!) / 255,
          b: (img.transferMaps?.[2]?.[Math.round(sample[2]!)] ?? sample[2]!) / 255,
        },
        sample[3]! / 255,
        img.blendMode, clipMask, groupAlpha
      );
    }
  }
  return work;
}

function *renderDisplayListLayerSteps(
  displayList: PdfDisplayList,
  options: RenderToPngOptions,
  scale: number,
  backdrop?: Uint8Array,
  window?: PdfCropRect,
  input?: RasterOperationInput,
  images?: RasterImageInput,
  storedOperations?: PdfStoredOperations,
  knockout = false,
  shapeOnly = false,
  scaleY = scale
): Generator<void, RgbaBitmap, void> {
  let work = 0;
  const [originX, originY] = displayList.origin ?? [0, 0];
  const pageTop = originY + displayList.height;
  const offsetX = window?.x ?? 0, offsetY = window?.y ?? 0;
  const width = window?.width ?? Math.max(1, Math.ceil(displayList.width * scale));
  const height = window?.height ?? Math.max(1, Math.ceil(displayList.height * scaleY));
  for (const op of paintOperations(displayList)) {
    if (op.kind === "glyph" && !op.value.outline) {
      getStandardFontOutlines(op.value.fontName);
    }
  }
  if (typeof (globalThis as { gc?: () => void }).gc === "function") {
    try { const gc = (globalThis as { gc?: () => void }).gc!; gc(); gc(); } catch { /* Optional host GC hints must not interrupt rendering. */ }
  }
  const scratch = !backdrop && !options.overprint ? input?.windowScratch : undefined;
  const size = width * height * 4;
  const previous = scratch?.rgba;
  const rgba = previous?.length === size && previous.buffer.byteLength === size + height
    ? previous : backdrop && !knockout ? backdrop.slice() : new Uint8Array(new ArrayBuffer(size + height), 0, size);
  if (scratch) {
    scratch.rgba = rgba;
    if (previous === rgba) new Uint8Array(rgba.buffer, size).fill(0);
  }
  if (options.overprint) createInkSurface(rgba, options.colorProfiles);
  // PDFBox GroupGraphics keeps the group's alpha separate from its backdrop.
  const groupAlpha = backdrop && !knockout ? new Float32Array(width * height) : undefined;

  // PDF.js beginDrawing: blend modes see the page's transparent backdrop,
  // never the viewer's white/custom background. Composite that background last.
  const deferBackground = !options.transparent && (input ? input.compositing : !!(storedOperations && (storedOperations.effects & 1)) || hasCompositingEffects(paintOperations(displayList)));
  const transparent = options.transparent || deferBackground;
  const bg = options.background ?? { r: 1, g: 1, b: 1 };
  const bgR = transparent ? 0 : Math.round(bg.r * 255);
  const bgG = transparent ? 0 : Math.round(bg.g * 255);
  const bgB = transparent ? 0 : Math.round(bg.b * 255);
  const bgA = transparent ? 0 : 255;
  if (!backdrop) {
    // Read the packed pixel in native byte order so bulk stores preserve RGBA
    // on either endianness. Keep the same bounded cooperative work interval.
    const pixel = new Uint32Array(Uint8Array.of(bgR, bgG, bgB, bgA).buffer)[0]!;
    const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);
    for (let at = 0; at < pixels.length; at += 16384) {
      pixels.fill(pixel, at, Math.min(at + 16384, pixels.length));
      if (at + 16384 <= pixels.length) yield;
    }
    work += pixels.length;
  }

  // Clips and paints share at most 128 crossings and one window-width coverage
  // row sequentially. Grow as needed; each compositor layer owns its scratch.
  const scanline: ScanlineScratch = {};
  const aaVec = options.cairoAntialias !== "none" && options.antialiasVector !== false;
  const aaTxt = options.cairoAntialias !== "none" && options.antialiasText !== false;
  // Reuse adjacent paints without retaining a page-sized mask for every clip.
  let cachedImageRectangleCoverage = false;
  let cachedClips: readonly PdfClipPath[] | undefined;
  let cachedStoredClips: PdfStoredClipPaths | undefined;
  let cachedClipMask: Uint8Array | undefined;
  let scratchClipLayer: Uint8Array | undefined;
  let cachedSoftMask: PdfSoftMask | undefined;
  let cachedSoftMaskPixels: Uint8Array | undefined;
  const imageClipMasks = new Map<readonly PdfEvaluatedImage[], Uint8Array>();
  let opIdx = 0;
  const operations = input ? undefined : paintOperations(displayList);
  let operationIndex = 0;
  if (storedOperations && !images) throw new Error("Stored captures require the asynchronous raster driver");
  const storedSource = storedOperations ? readStoredOperations(storedOperations, images?.signal) : undefined;
  while (true) {
    let original: PdfPaintOperation;
    if (input) {
      // Advancing may recycle every borrowed resource, including object identities.
      if (cachedClips) cachedStoredClips = undefined;
      cachedClips = undefined; cachedSoftMask = undefined; imageClipMasks.clear();
      input.requested = true;
      yield;
      const next = input.next!; input.next = undefined;
      if (next.done) break;
      original = next.value;
    } else if (storedSource) {
      if (cachedClips) cachedStoredClips = undefined;
      cachedClips = undefined; cachedSoftMask = undefined; imageClipMasks.clear();
      let next: IteratorResult<PdfPaintOperation> | undefined;
      images!.pathRequest = async () => { next = await storedSource.next(); };
      yield;
      if (next!.done) break;
      original = next!.value;
    } else {
      if (operationIndex === operations!.length) break;
      original = operations![operationIndex++]!;
    }
    if (++opIdx % 96 === 0 && typeof (globalThis as { gc?: () => void }).gc === "function") {
      try { (globalThis as { gc?: () => void }).gc?.(); } catch { /* Optional host GC hints must not interrupt rendering. */ }
    }
    if (++work % 16384 === 0) yield;
    const glyphOutline = original.kind === "glyph" || (original.kind === "path" && original.glyphOutline);
    if (options.hideText && (original.textSource || glyphOutline)) continue;
    if (original.kind === "glyph" && (options.hideText || original.value.renderMode === 3 || (!original.value.outline && !original.value.unicode.trim()))) continue;
    if (knockout && !shapeOnly) {
      // Shape removes prior siblings independently of opacity. Render each
      // object against the initial group backdrop, never the previous sibling.
      // Both scratch layers are bounded by the caller's raster window.
      const childList = { ...displayList, operations: [original] };
      const childOptions = { ...options, transparent: true };
      const shape = yield* renderDisplayListLayerSteps(childList, childOptions, scale, undefined, window, undefined, images, undefined, false, true, scaleY);
      const child = yield* renderDisplayListLayerSteps(childList, childOptions, scale, backdrop, window, undefined, images, undefined, false, false, scaleY);
      for (let i = 0; i < rgba.length; i += 4) {
        if (++work % 16384 === 0) yield;
        const remaining = rgba[i + 3]! / 255 * (1 - shape.data[i + 3]! / 255);
        const alpha = child.data[i + 3]! / 255;
        const combined = alpha + remaining;
        for (let channel = 0; channel < 3; channel++) {
          rgba[i + channel] = combined ? Math.round((child.data[i + channel]! * alpha + rgba[i + channel]! * remaining) / combined) : 0;
        }
        rgba[i + 3] = Math.round(combined * 255);
      }
      continue;
    }
    let operation = original.kind === "glyph" ? { kind: "path" as const, value: glyphPaint(original.value) } : original;
    let fillEdges: Iterable<Edge | undefined> | undefined;
    const collapsed: Edge[] = [];
    let outlineEdges: Iterable<Edge | undefined> | undefined;
    // LCD font hints refine horizontal coverage on image surfaces. Fast
    // trades vector edge precision for one scanline; it leaves fonts alone.
    const sampleColumns = glyphOutline && (options.cairoAntialias === "subpixel" || options.cairoAntialias === "best") ? 12 : 4;
    const sampleRows = glyphOutline ? (options.cairoAntialias === "best" ? 8 : 4) : options.cairoAntialias === "fast" ? 1 : 4;
    const strokeMode = options.thinLineMode === "shape" ? "none" : options.thinLineMode;
    if (operation.kind === "path") {
      const path = operation.value;
      if (path.fillColor) {
        fillEdges = yield* cacheEdgesSteps(screenFillEdges(path.segments, scale, originX, pageTop, offsetX, offsetY, path.storedSegments, images, false, collapsed, scaleY), path.storedSegments?.storage, images);
        // Splash adjusts a single axis-aligned filled rectangle to device pixels.
        // A positive subpixel side must survive even between sampling rows.
        // Adjust paint only: clips, glyphs, compound paths and Cairo keep geometry.
        if (!options.cairoSolidColors && !glyphOutline && Array.isArray(fillEdges) && fillEdges.length === 4) {
          const edges: Edge[] = fillEdges;
          const rectangle = edges.every((edge, i) => {
            const next = edges[(i + 1) % 4]!;
            return edge.x1 === next.x0 && edge.y1 === next.y0 &&
              ((edge.x0 === edge.x1 && edge.y0 !== edge.y1 && next.y0 === next.y1) ||
               (edge.y0 === edge.y1 && edge.x0 !== edge.x1 && next.x0 === next.x1));
          });
          if (rectangle) {
            const minX = Math.min(edges[0]!.x0, edges[2]!.x0), maxX = Math.max(edges[0]!.x0, edges[2]!.x0);
            const minY = Math.min(edges[0]!.y0, edges[2]!.y0), maxY = Math.max(edges[0]!.y0, edges[2]!.y0);
            if (maxX - minX < 1 || maxY - minY < 1) {
              const left = Math.round(minX), right = Math.max(left + 1, Math.round(maxX));
              const top = Math.round(minY), bottom = Math.max(top + 1, Math.round(maxY));
              for (const edge of edges) {
                edge.x0 = edge.x0 === minX ? left : right; edge.x1 = edge.x1 === minX ? left : right;
                edge.y0 = edge.y0 === minY ? top : bottom; edge.y1 = edge.y1 === minY ? top : bottom;
              }
            }
          }
        }
      }
      if (path.strokeColor) outlineEdges = yield* cacheEdgesSteps(strokeEdges(strokeContourPoints(path, displayList.height, scale, originX, originY, offsetX, offsetY, images, strokeMode, scaleY)), path.storedSegments?.storage, images);
      if ((!fillEdges || Array.isArray(fillEdges)) && (!outlineEdges || Array.isArray(outlineEdges))) {
        // Cull using actual fill and stroke outlines, including caps and joins,
        // before constructing clip masks. Oversized streaming paths stay visible.
        // Subpixel stroke alignment can round the lower edge and expand the
        // upper edge to a full pixel. Leave room for that later adjustment.
        const margin = outlineEdges ? 2 : 0;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        bounds: for (const edges of [fillEdges, outlineEdges]) for (const edge of (edges ?? []) as Edge[]) {
          minX = Math.min(minX, edge.x0, edge.x1); minY = Math.min(minY, edge.y0, edge.y1);
          maxX = Math.max(maxX, edge.x0, edge.x1); maxY = Math.max(maxY, edge.y0, edge.y1);
          // Bounds only expand. Once they overlap the window, later edges
          // cannot make this paint eligible for culling.
          if (maxX >= -margin && maxY >= -margin && minX <= width + margin && minY <= height + margin) break bounds;
        }
        if (maxX < -margin || maxY < -margin || minX > width + margin || minY > height + margin) continue;
      }
    }
    if (operation.kind === "group") {
      const group = operation.value;
      const bitmap = (yield* renderDisplayListLayerSteps(
        { ...displayList, operations: group.operations },
        { ...options, transparent: true }, scale, !shapeOnly && needsGroupBackdrop(group) ? rgba : undefined, window, undefined, images, group.storedOperations, group.knockout, shapeOnly, scaleY
      ));
      for (let i = 3; i < bitmap.data.length; i += 4) { if (++work % 16384 === 0) yield; bitmap.data[i] = Math.round(bitmap.data[i]! * (shapeOnly ? 1 : group.alpha)); }
      operation = { kind: "image", value: {
        name: "TransparencyGroup", width: bitmap.width, height: bitmap.height, decodedRgba: bitmap.data,
        matrix: [bitmap.width / scale, 0, 0, bitmap.height / scaleY, originX + offsetX / scale, pageTop - (offsetY + bitmap.height) / scaleY],
        colorSpace: "DeviceRGB", bitsPerComponent: 8, blendMode: group.blendMode, clipRect: group.clipRect,
      } };
    }
    const imageRectangleCoverage = !!options.splashImageSampling && original.kind === "image" &&
      ((original.value.matrix[1] === 0 && original.value.matrix[2] === 0) ||
       (original.value.matrix[0] === 0 && original.value.matrix[3] === 0));
    const clips = original.value.clipPaths;
    const storedClips = original.value.storedClipPaths?.count ? original.value.storedClipPaths : undefined;
    let clipMask = (clips || storedClips) && clips === cachedClips && imageRectangleCoverage === cachedImageRectangleCoverage && (storedClips === undefined ? cachedStoredClips === undefined :
      storedClips.storage === cachedStoredClips?.storage && storedClips.position === cachedStoredClips.position &&
      storedClips.count === cachedStoredClips.count && storedClips.height === cachedStoredClips.height) ? cachedClipMask : undefined;
    if ((clips || storedClips) && !clipMask) {
      clipMask = cachedClipMask ?? (cachedClipMask = new Uint8Array(width * height));
      let firstClip = true;
      for (const clip of replayClips(clips, storedClips, images)) {
        if (!clip) { yield; continue; }
        if (++work % 16384 === 0) yield;
        const { segments, fillRule } = "segments" in clip ? clip : { segments: clip, fillRule: "nonzero" as const };
        (yield* fillMaskScanline4x4Steps(clipMask, width, height, scanline, screenFillEdges(segments, scale, originX, pageTop, offsetX, offsetY, "segments" in clip ? clip.storedSegments : undefined, images, false, undefined, scaleY), fillRule, !firstClip, imageRectangleCoverage));
        firstClip = false;
      }
      cachedClips = clips;
      cachedImageRectangleCoverage = imageRectangleCoverage;
      // Clip vectors are immutable in backing storage. Copy the descriptor's
      // scalars because streamed producers may recycle the descriptor object.
      cachedStoredClips = storedClips ? { ...storedClips } : undefined;
    }
    const softMask = shapeOnly ? undefined : original.value.softMask;
    if (softMask) {
      if (softMask !== cachedSoftMask) {
        cachedSoftMaskPixels = (yield* renderSoftMaskSteps(softMask, displayList, scale, window, images, options.cairoSolidColors, scaleY)).data;
        cachedSoftMask = softMask;
      }
      if (clipMask) {
        clipMask = clipMask.slice();
        for (let px = 0; px < width * height; px++) { if (++work % 16384 === 0) yield; clipMask[px] = Math.round(clipMask[px]! * cachedSoftMaskPixels![px * 4 + 3]! / 255); }
      } else {
        clipMask = cachedSoftMaskPixels;
      }
    }
    const imageClips = original.value.clipImages;
    if (imageClips) {
      let imageMask = imageClipMasks.get(imageClips);
      if (!imageMask) {
        imageMask = new Uint8Array(width * height).fill(255);
        for (const image of imageClips) {
          if (++work % 16384 === 0) yield;
          const layer = (yield* renderDisplayListLayerSteps({
            ...displayList, rotation: 0, paths: [], glyphs: [], images: [image], operations: [{ kind: "image", value: image }],
          }, { scale, transparent: true }, scale, undefined, window, undefined, images, undefined, false, false, scaleY)).data;
          for (let px = 0; px < width * height; px++) { if (++work % 16384 === 0) yield; imageMask[px] = Math.round(imageMask[px]! * layer[px * 4 + 3]! / 255); }
        }
        if (imageClipMasks.size === 4) imageClipMasks.delete(imageClipMasks.keys().next().value!);
        imageClipMasks.set(imageClips, imageMask);
      }
      if (clipMask) {
        const combined = new Uint8Array(width * height);
        for (let px = 0; px < width * height; px++) {
          if (++work % 16384 === 0) yield;
          const cm = clipMask.length === width * height ? clipMask[px]! : clipMask[px * 4 + 3]!;
          combined[px] = Math.round(cm * imageMask[px]! / 255);
        }
        clipMask = combined;
      } else {
        clipMask = imageMask;
      }
    }
    if (operation.kind === "path") {
      const path = operation.value;
      if (path.fillColor) {
        const edges = fillEdges!;
        const clipScreen: [number, number, number, number] | undefined = path.clipRect ? [(path.clipRect[0] - originX) * scale - offsetX, (pageTop - path.clipRect[3]) * scaleY - offsetY, (path.clipRect[2] - originX) * scale - offsetX, (pageTop - path.clipRect[1]) * scaleY - offsetY] : undefined;
        (yield* fillEdgesScanlineSteps(rgba, width, height, scanline, edges, transferColor(options.cairoSolidColors ? cairoColor(path.fillColor) : path.fillColor, path.transferMaps), shapeOnly ? 1 : path.fillAlpha ?? 1, path.fillRule ?? "nonzero", clipScreen, (glyphOutline ? aaTxt : aaVec), path.blendMode, clipMask, groupAlpha, undefined, undefined,
          Array.isArray(edges) && collapsed.length <= 128 ? collapsed : screenFillEdges(path.segments, scale, originX, pageTop, offsetX, offsetY, path.storedSegments, images, true, undefined, scaleY), glyphOutline && !aaTxt, sampleColumns, sampleRows));
      }
      if (path.strokeColor) {
        const strokeAlpha = shapeOnly ? 1 : path.strokeAlpha ?? 1;
        const edges = outlineEdges!;
        const clipScreen: [number, number, number, number] | undefined = path.clipRect
          ? [(path.clipRect[0] - originX) * scale - offsetX, (pageTop - path.clipRect[3]) * scaleY - offsetY, (path.clipRect[2] - originX) * scale - offsetX, (pageTop - path.clipRect[1]) * scaleY - offsetY] : undefined;
        (yield* fillEdgesScanlineSteps(rgba, width, height, scanline, edges, transferColor(options.cairoSolidColors ? cairoColor(path.strokeColor) : path.strokeColor, path.transferMaps), strokeAlpha, "nonzero", clipScreen,
          glyphOutline ? aaTxt : aaVec, path.blendMode, clipMask, groupAlpha,
          !glyphOutline && path.strokeWidth > 0 && (strokeMode === "none" || strokeMode === "solid")
            ? [path.strokeWidth * scale * (path.strokeMatrix ? Math.hypot(path.strokeMatrix[0], path.strokeMatrix[2]) : 1),
              path.strokeWidth * scaleY * (path.strokeMatrix ? Math.hypot(path.strokeMatrix[1], path.strokeMatrix[3]) : 1)]
            : undefined,
          // Splash uses the signed device x component, including under
          // rotation/reflection, and truncates opacity to eight bits.
          options.thinLineMode === "shape" && path.strokeWidth > 0
            ? Math.max(0, Math.min(255, Math.trunc(path.strokeWidth * scale * (path.strokeMatrix?.[0] ?? 1) * 255))) / 255
            : undefined, undefined, false, sampleColumns, sampleRows, strokeMode === "solid"));
      }
    } else if (operation.kind === "image") {
      work = yield* paintImageSteps({ data: rgba, width, height }, operation.value, displayList, scale, window,
        images, clipMask, groupAlpha, !!options.splashImageSampling && original.kind === "image", work, scaleY);
    }
  }

  if (backdrop && groupAlpha) {
    // PDFBox GroupGraphics.removeBackdrop:
    // C = Cn + (Cn - C0) * (alpha0 / alphagn - alpha0).
    // This retains inner blending without compositing the backdrop twice.
    for (let i = 0; i < rgba.length; i += 4) {
    if (++work % 16384 === 0) yield;
      const alpha = groupAlpha[i / 4]!;
      if (alpha === 0) {
        rgba.fill(0, i, i + 4);
        continue;
      }
      const factor = backdrop[i + 3]! / 255 * (1 / alpha - 1);
      for (let channel = 0; channel < 3; channel++) {
    if (++work % 16384 === 0) yield;
        const color = rgba[i + channel]!;
        rgba[i + channel] = Math.max(0, Math.min(255,
          Math.round(color + (color - backdrop[i + channel]!) * factor)));
      }
      rgba[i + 3] = Math.round(alpha * 255);
    }
  }

  if (deferBackground) {
    for (let i = 0; i < rgba.length; i += 4) {
    if (++work % 16384 === 0) yield;
      const alpha = rgba[i + 3]! / 255;
      rgba[i] = Math.round(rgba[i]! * alpha + bg.r * 255 * (1 - alpha));
      rgba[i + 1] = Math.round(rgba[i + 1]! * alpha + bg.g * 255 * (1 - alpha));
      rgba[i + 2] = Math.round(rgba[i + 2]! * alpha + bg.b * 255 * (1 - alpha));
      rgba[i + 3] = 255;
    }
  }
  for (const scratch of [cachedClipMask, scratchClipLayer, cachedSoftMaskPixels, ...imageClipMasks.values()]) {
    if (scratch && typeof (scratch.buffer as ArrayBuffer & { transfer?: (n: number) => ArrayBuffer }).transfer === "function" && scratch.byteOffset === 0 && scratch.byteLength === scratch.buffer.byteLength) {
      try { (scratch.buffer as ArrayBuffer & { transfer: (n: number) => ArrayBuffer }).transfer(0); } catch { /* Detachment is best effort for host buffers. */ }
    }
  }
  return { width, height, data: rgba };
}

export type PdfRasterWindowOptions = Pick<RenderToPngOptions, "overprint" | "colorProfiles" | "hideText" | "cairoAntialias" | "splashImageSampling" | "scale" | "dpi" | "dpiX" | "dpiY" | "background" | "transparent" | "antialiasText" | "antialiasVector" | "thinLineMode">;

/** Rasterize a window in the unrotated, scaled media-box pixel grid. Surface and
 * mask dimensions follow the window; evaluated operations/resources remain owned
 * by the caller. Crop and rotation belong to the driver. */
export function *renderDisplayListWindowSteps(displayList: PdfDisplayList, window: PdfCropRect,
  options: PdfRasterWindowOptions = {}): Generator<void, RgbaBitmap, void> {
  const [scale, scaleY] = rasterWindowScale(displayList, window, options);
  return yield* renderDisplayListLayerSteps(displayList, options, scale, undefined, window, undefined, undefined, undefined, false, false, scaleY);
}

function rasterWindowScale(page: Pick<PdfDisplayList, "width" | "height" | "userUnit">, window: PdfCropRect, options: PdfRasterWindowOptions): readonly [number, number] {
  const userUnit = page.userUnit ?? 1;
  const resolution = options.dpiX ?? (options.scale === undefined ? options.dpi : undefined);
  const dpi = resolution === undefined ? undefined : resolution * userUnit;
  const scale = (options.dpiX !== undefined ? options.dpiX / 72 : options.scale ?? (options.dpi ? options.dpi / 72 : 1.5)) * userUnit;
  // Match the page driver's DPI arithmetic, including fractional scaling DPI.
  const extent = (points: number) => Math.max(1, Math.ceil(dpi === undefined ? points * scale : points * dpi / 72));
  const scaleY = options.dpiY !== undefined ? options.dpiY / 72 * userUnit : scale;
  const resolutionY = options.dpiY ?? resolution;
  const width = extent(page.width), height = Math.max(1, Math.ceil(resolutionY === undefined ? page.height * scaleY : page.height * (resolutionY * userUnit) / 72));
  if (![scale, scaleY].every(value => Number.isFinite(value) && value > 0) || ![width, height, window.x, window.y, window.width, window.height, window.x + window.width, window.y + window.height, window.width * window.height * 4].every(Number.isSafeInteger)
    || window.x < 0 || window.y < 0 || window.width <= 0 || window.height <= 0 || window.x + window.width > width || window.y + window.height > height) throw new RangeError("Invalid PDF raster window");
  return [scale, scaleY];
}

/** Consume a replayable operation source without collecting a page display list.
 * Opaque output uses stored effect flags or a compositing prepass to preserve
 * background quantization.
 * Each operation is painted before advancing its source. Individual paths,
 * resources and nested captures still have the evaluator's memory ownership. */
export async function renderOperationStreamWindow(page: Pick<PdfDisplayList, "width" | "height" | "origin" | "userUnit"> & Partial<Pick<PdfDisplayList, "rotation">>,
  operations: (() => AsyncIterable<PdfPaintOperation>) | PdfStoredOperations, window: PdfCropRect,
  options: PdfRasterWindowOptions & { readonly signal?: AbortSignal } = {}, samplerCache: RetainedImageSamplerCache = {}): Promise<RgbaBitmap> {
  const [scale, scaleY] = rasterWindowScale(page, window, options);
  const { signal } = options; signal?.throwIfAborted();
  async function* cursor(operations: () => AsyncIterable<PdfPaintOperation>): AsyncGenerator<PdfPaintOperation, void, void> {
    const source = operations()[Symbol.asyncIterator](); let failed = false, pulls = 0;
    try {
      while (true) {
        signal?.throwIfAborted();
        const next = await source.next(); signal?.throwIfAborted();
        if (next.done) return;
        yield next.value;
        if (++pulls % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    } catch (error) { failed = true; throw error; }
    finally { try { await source.return?.(); } catch (error) { if (!failed) await Promise.reject(error); } }
  }
  const input: RasterOperationInput = { windowScratch: retainedWindowScratch.get(samplerCache), requested: false, next: undefined, compositing: typeof operations !== "function" && !!(operations.effects & 1) };
  if (!options.transparent && typeof operations === "function") for await (const operation of cursor(operations)) {
    if (hasCompositingEffects([operation])) { input.compositing = true; break; }
  }
  const list: PdfDisplayList = { ...page, pageIndex: 0, rotation: page.rotation ?? 0, glyphs: [], paths: [], images: [], annotations: [], operations: [] };
  const images: RasterImageInput = {signal};
  // Stored replay already checks cancellation and owns its borrowed buffers.
  // Pull it directly; the raster driver below checks again before painting.
  const source = typeof operations === "function" ? cursor(operations) : readStoredOperations(operations, signal, [
    (page.origin?.[0] ?? 0) + window.x / scale,
    (page.origin?.[1] ?? 0) + page.height - (window.y + window.height) / scaleY,
    (page.origin?.[0] ?? 0) + (window.x + window.width) / scale,
    (page.origin?.[1] ?? 0) + page.height - window.y / scaleY
  ]);
  const work = renderDisplayListLayerSteps(list, options, scale, undefined, window, input, images, undefined, false, false, scaleY);
  let failed = false, ticks = 0, samples = 0, yieldedAt = performance.now(), sinceYield = 0;
  try {
    let step = work.next();
    while (!step.done) {
      signal?.throwIfAborted();
      if (input.requested) { input.requested = false; input.next = await source.next(); }
      if (images.pathRequest) { const request = images.pathRequest; images.pathRequest = undefined; await request(); }
      let sampled = false;
      if (images.request) {
        const request = images.request; images.request = undefined;
        if (request.kind === "prepare") {
          const cached = samplerCache.current, image = request.image;
          if (cached && cached.image.storedRgba!.storage === image.storedRgba!.storage
            && cached.image.storedRgba!.position === image.storedRgba!.position
            && cached.image.storedRgba!.palette?.[0] === image.storedRgba!.palette?.[0]
            && cached.image.storedRgba!.palette?.[1] === image.storedRgba!.palette?.[1]
            && cached.image.width === image.width && cached.image.height === image.height
            && cached.widthScale === request.widthScale && cached.heightScale === request.heightScale) images.sampler = cached.sampler;
          else {
            images.sampler = await prepareRetainedImageSampler(image, request.widthScale, request.heightScale, signal);
            samplerCache.current = { image, widthScale: request.widthScale, heightScale: request.heightScale, sampler: images.sampler };
          }
        }
        else {
          sampled = true;
          const pending = request.sampler.sample(request.u,request.v,request.smooth,request.out);
          if (pending) await pending;
        }
      }
      sinceYield++;
      // Check elapsed time often, but batch cheap samples between timer turns.
      // The work ceiling still permits cancellation with a frozen Worker clock.
      if ((sampled ? ++samples % 1024 === 0 : ++ticks % 32 === 0) && (sinceYield >= (sampled ? 16384 : 1024) || performance.now() - yieldedAt >= 8)) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        yieldedAt = performance.now(); sinceYield = 0;
      }
      signal?.throwIfAborted(); step = work.next();
    }
    return step.value;
  } catch (error) { failed = true; throw error; }
  finally { work.return(undefined as never); await source.return(undefined).catch(error => { if (!failed) throw error; }); }
}

export function *renderDisplayListToBitmapSteps(
  displayList: PdfDisplayList,
  options: RenderToPngOptions = {}
): Generator<void, RgbaBitmap, void> {
  const userUnit = displayList.userUnit ?? 1;
  const baseScale = options.scale ?? (options.dpi ? options.dpi / 72 : 1.5);
  const scaleX = (options.dpiX !== undefined ? options.dpiX / 72 : baseScale) * userUnit;
  const scaleY = (options.dpiY !== undefined ? options.dpiY / 72 : baseScale) * userUnit;
  const resolutionX = options.dpiX ?? (options.scale === undefined ? options.dpi : undefined);
  const dpiX = resolutionX === undefined ? undefined : resolutionX * userUnit;
  const resolutionY = options.dpiY ?? (options.scale === undefined ? options.dpi : undefined);
  const dpiY = resolutionY === undefined ? undefined : resolutionY * userUnit;
  const rounding = options.dpiX !== undefined || options.dpiY !== undefined || options.dpi !== undefined ? Math.ceil : Math.round;
  // Multiply by DPI before dividing: 792 * (150 / 72) exceeds 1650 by one ULP.
  const extent = (points: number, scale: number, dpi?: number) => rounding(dpi === undefined ? points * scale : points * dpi / 72);
  const window = { x: 0, y: 0, width: Math.max(1, extent(displayList.width, scaleX, dpiX)), height: Math.max(1, extent(displayList.height, scaleY, dpiY)) };
  const box: readonly [number, number, number, number] = options.useCropBox ? getDisplayListCropBox(displayList) : [0, 0, displayList.width, displayList.height];
  let crop = window;
  if (options.useCropBox) {
    crop = getBitmapCropRect(window.width, window.height, {
      x: box[0] * scaleX, y: (displayList.height - box[3]) * scaleY,
      width: extent(box[2] - box[0], scaleX, dpiX), height: extent(box[3] - box[1], scaleY, dpiY),
    });
  }
  const origin = getRotatedRasterOrigin(displayList, crop, scaleX, scaleY, box);
  let result = yield* renderDisplayListLayerSteps({ ...displayList, origin }, options, scaleX, undefined, window, undefined, undefined, undefined, false, false, scaleY);
  if (options.useCropBox) result = yield* cropRgbaBitmapSteps(result, crop);
  result = (yield* rotateRgbaBitmapQuarterTurnsSteps(result, displayList.rotation ?? 0));
  if (options.cropRect && options.cropRect.x >= 0 && options.cropRect.y >= 0) {
    result = yield* cropRgbaBitmapSteps(result, options.cropRect);
  } else if (options.cropRect) {
    const crop = getRasterCropRect(result.width, result.height, options.cropRect);
    const data = new Uint8Array(crop.width * crop.height * 4);
    if (!options.transparent) {
      const bg = options.background ?? { r: 1, g: 1, b: 1 };
      const pixel = [Math.round(bg.r * 255), Math.round(bg.g * 255), Math.round(bg.b * 255), 255];
      for (let at = 0; at < data.length; at += 4) {
        if (at % 65536 === 0) yield;
        data.set(pixel, at);
      }
    }
    const left = Math.max(0, crop.x), right = Math.min(result.width, crop.x + crop.width);
    for (let y = Math.max(0, crop.y); y < Math.min(result.height, crop.y + crop.height); y++) {
      yield;
      if (left < right) data.set(result.data.subarray((y * result.width + left) * 4, (y * result.width + right) * 4),
        ((y - crop.y) * crop.width + left - crop.x) * 4);
    }
    result = { width: crop.width, height: crop.height, data };
  }
  return result;
}

export function *renderDisplayListToPngSteps(
  displayList: PdfDisplayList,
  options: RenderToPngOptions = {}
): Generator<void, Uint8Array, void> {
  const bmp = (yield* renderDisplayListToBitmapSteps(displayList, options));
  return (yield* encodeRgbaToPngSteps(bmp.width, bmp.height, bmp.data));
}

function pdfBlendModeToCss(mode?: string): string | undefined {
  if (!mode || mode === "Normal" || mode === "Compatible") return undefined;
  const map: Record<string, string> = {
    Multiply: "multiply",
    Screen: "screen",
    Overlay: "overlay",
    Darken: "darken",
    Lighten: "lighten",
    ColorDodge: "color-dodge",
    ColorBurn: "color-burn",
    HardLight: "hard-light",
    SoftLight: "soft-light",
    Difference: "difference",
    Exclusion: "exclusion",
    Hue: "hue",
    Saturation: "saturation",
    Color: "color",
    Luminosity: "luminosity",
  };
  return map[mode];
}

function *escapeXmlTextSteps(str: string): Generator<void, string, void> {
  let work = 0;
  let valid = "";
  for (const char of str) {
    if (++work % 16384 === 0) yield;
    const cp = char.codePointAt(0)!;
    // XML 1.0's Char production excludes controls, lone surrogates, FFFE and
    // FFFF even when written as numeric entities. Keep the glyph shape intact.
    if (cp === 9 || cp === 10 || cp === 13 || (cp >= 0x20 && cp <= 0xd7ff) ||
        (cp >= 0xe000 && cp <= 0xfffd) || cp >= 0x10000) valid += char;
  }
  return encodeToXmlString(valid);
}

function *svgImageSteps(image: PdfEvaluatedImage, pageHeight: number): Generator<void, string, void> {
  let work = 0;
  if (!image.decodedRgba) return "";
  const png = (yield* encodeRgbaToPngSteps(image.width, image.height, image.decodedRgba));
  const chunks: string[] = [];
  for (let offset = 0; offset < png.length; offset += 8192)
    { if (++work % 16384 === 0) yield; chunks.push(String.fromCharCode(...png.subarray(offset, offset + 8192))); }
  const [a, b, c, d, e, f] = image.matrix;
  return `<image width="1" height="1" preserveAspectRatio="none" transform="matrix(${a} ${-b} ${-c} ${d} ${e + c} ${pageHeight - f - d})" href="data:image/png;base64,${btoa(chunks.join(""))}"/>`;
}

function *svgPathDataSteps(segments: readonly PdfPathSegment[], height: number, matrix?: readonly number[]): Generator<void, string, void> {
  let work = 0;
  const parts: string[] = [];
  for (const segment of segments) {
    if (++work % 16384 === 0) yield;
    const part = svgPathSegment(segment, height, matrix);
    if (part !== undefined) parts.push(part);
  }
  return parts.join(" ");
}

interface PdfSvgDimensions {
  readonly dimensionUnit?: "pt";
}

function svgPageStart(displayList:Pick<PdfDisplayList,"width"|"height"|"origin"|"rotation"|"cropBox"|"userUnit">,options:RenderToPngOptions & PdfSvgDimensions){
  const baseScale=options.scale??(options.dpi?options.dpi/72:1);
  const scaleX = options.dpiX !== undefined ? options.dpiX / 72 : baseScale;
  const scaleY = options.dpiY !== undefined ? options.dpiY / 72 : baseScale;
  const [originX, originY] = displayList.origin ?? [0, 0];
  const viewport = new PageViewport({ viewBox: [originX, originY, originX + displayList.width, originY + displayList.height], userUnit: displayList.userUnit ?? 1, scale: 1, rotation: displayList.rotation ?? 0 });
  const quarterTurn = displayList.rotation === 90 || displayList.rotation === 270;
  const outputScaleX = quarterTurn ? scaleY : scaleX;
  const outputScaleY = quarterTurn ? scaleX : scaleY;
  let bounds = [0, 0, viewport.width, viewport.height];
  if (options.useCropBox) {
    // PDF.js PageViewport.convertToViewportRectangle transforms both corners.
    const box = getDisplayListCropBox(displayList);
    const [x0, y0, x1, y1] = [box[0] + originX, box[1] + originY, box[2] + originX, box[3] + originY];
    const [a, b, c, d, e, f] = viewport.transform;
    bounds = [a * x0 + c * y0 + e, b * x0 + d * y0 + f, a * x1 + c * y1 + e, b * x1 + d * y1 + f];
  }
  const viewX = Math.min(bounds[0]!, bounds[2]!), viewY = Math.min(bounds[1]!, bounds[3]!);
  const viewWidth = Math.abs(bounds[2]! - bounds[0]!), viewHeight = Math.abs(bounds[3]! - bounds[1]!);
  const fullW = Math.max(1, Math.round(viewWidth * outputScaleX));
  const fullH = Math.max(1, Math.round(viewHeight * outputScaleY));
  const cropX = options.cropRect ? options.cropRect.x / outputScaleX : 0;
  const vbX = viewX + cropX;
  const cropY = options.cropRect ? options.cropRect.y / outputScaleY : 0;
  const vbY = viewY + cropY;
  const vbW =
    options.cropRect && options.cropRect.width > 0
      ? options.cropRect.width / outputScaleX
      : Math.max(1, viewWidth - cropX);
  const vbH =
    options.cropRect && options.cropRect.height > 0
      ? options.cropRect.height / outputScaleY
      : Math.max(1, viewHeight - cropY);
  const outW =
    options.cropRect && options.cropRect.width > 0
      ? Math.round(options.cropRect.width)
      : Math.max(1, fullW - Math.round(options.cropRect?.x ?? 0));
  const outH =
    options.cropRect && options.cropRect.height > 0
      ? Math.round(options.cropRect.height)
      : Math.max(1, fullH - Math.round(options.cropRect?.y ?? 0));
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${options.dimensionUnit === "pt" ? `${vbW}pt` : outW}" height="${options.dimensionUnit === "pt" ? `${vbH}pt` : outH}" viewBox="${vbX} ${vbY} ${vbW} ${vbH}">`,
  ];
  if (!options.transparent) {
    const bg = options.background ?? { r: 1, g: 1, b: 1 };
    parts.push(`  <rect x="${vbX}" y="${vbY}" width="${vbW}" height="${vbH}" fill="rgb(${Math.round(bg.r * 255)},${Math.round(bg.g * 255)},${Math.round(bg.b * 255)})"/>`);
  }
  parts.push('<g style="isolation:isolate">');
  if (displayList.rotation || originX || originY || (displayList.userUnit ?? 1) !== 1) {
    // Paths and images below already flip PDF y coordinates. Compose that
    // inverse flip with PDF.js's viewport transform to rotate every paint.
    const [a, b, c, d, e, f] = viewport.transform;
    parts.push(`<g transform="matrix(${a} ${b} ${-c} ${-d} ${e + c * displayList.height} ${f + d * displayList.height})">`);
  }
  return {parts,scaleX,scaleY,originX,originY,pointWidth:vbW,pointHeight:vbH};
}

export function *renderDisplayListToSvgSteps(
  displayList: PdfDisplayList,
  options: RenderToPngOptions & PdfSvgDimensions = {}
): Generator<void, string, void> {
  const baseScale = options.scale ?? (options.dpi ? options.dpi / 72 : 1);
  if (containsBackdropGroup(paintOperations(displayList))) {
    // SVG opacity/mask groups cannot reproduce PDF backdrop removal. Use the
    // bitmap compositor for knockout or non-isolated backdrop blending.
    const bitmap = (yield* renderDisplayListToBitmapSteps(displayList, { ...options, scale: baseScale }));
    const embedded = (yield* svgImageSteps({
      name: "PageComposite", width: bitmap.width, height: bitmap.height, decodedRgba: bitmap.data,
      matrix: [bitmap.width, 0, 0, bitmap.height, 0, 0], colorSpace: "DeviceRGB", bitsPerComponent: 8,
    }, bitmap.height));
    const frame = svgPageStart(displayList, options);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${options.dimensionUnit === "pt" ? `${frame.pointWidth}pt` : bitmap.width}" height="${options.dimensionUnit === "pt" ? `${frame.pointHeight}pt` : bitmap.height}" viewBox="0 0 ${bitmap.width} ${bitmap.height}">${embedded}</svg>\n`;
  }
  const {parts,scaleX,scaleY,originX,originY}=svgPageStart(displayList,options);
  let clipId = 0;
  const softMaskIds = new Map<PdfSoftMask, string>();
  const appendOperations = (operations: readonly PdfPaintOperation[]): void => {
    for (const original of operations) {
      if (options.hideText && original.textSource) continue;
      if (original.kind === "glyph" && (options.hideText || original.value.renderMode === 3 || (!original.value.outline && !original.value.unicode.trim()))) continue;
      const operation = original.kind === "glyph" ? { kind: "path" as const, value: glyphPaint(original.value) } : original;
      if ((original.kind === "group" && original.value.storedOperations) || original.value.softMask?.storedOperations) throw new Error("Stored captures require the asynchronous raster driver");
      if (original.value.storedClipPaths?.count) throw new Error("Stored clips require the asynchronous raster driver");
      const clips = original.value.clipPaths ?? [];
      const imageClips = original.value.clipImages ?? [];
      // Blend the finished masked/clipped paint with its parent backdrop.
      // A blend inside a mask group only sees that group's transparent buffer.
      const blend = pdfBlendModeToCss(original.value.blendMode);
      if (blend) parts.push(`<g style="mix-blend-mode:${blend}">`);
      const softMask = original.value.softMask;
      if (softMask) {
        let id = softMaskIds.get(softMask);
        if (!id) {
          id = `soft-mask-${clipId++}`;
          softMaskIds.set(softMask, id);
          const bitmap = renderSoftMask(softMask, displayList, Math.max(scaleX, scaleY));
          const image: PdfEvaluatedImage = {
            name: id, width: bitmap.width, height: bitmap.height, decodedRgba: bitmap.data,
            matrix: [displayList.width, 0, 0, displayList.height, originX, originY], colorSpace: "DeviceGray", bitsPerComponent: 8,
          };
          parts.push(`<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="${originX}" y="${-originY}" width="${displayList.width}" height="${displayList.height}" style="mask-type:alpha">${svgImage(image, displayList.height)}</mask></defs>`);
        }
        parts.push(`<g mask="url(#${id})">`);
      }
      for (const clip of clips) {
        const { segments, fillRule } = "segments" in clip ? clip : { segments: clip, fillRule: "nonzero" as const };
        const id = `text-clip-${clipId++}`;
        if ("segments" in clip && clip.storedSegments) throw new Error("Stored PDF paths require the asynchronous raster driver");
        const path = `<path d="${svgPathData(segments, displayList.height)}" clip-rule="${fillRule}"/>`;
        parts.push(`<defs><clipPath id="${id}" clipPathUnits="userSpaceOnUse">${path}</clipPath></defs><g clip-path="url(#${id})">`);
      }
      for (const image of imageClips) {
        const id = `image-clip-${clipId++}`;
        parts.push(`<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="${originX}" y="${-originY}" width="${displayList.width}" height="${displayList.height}" style="mask-type:alpha">${svgImage(image, displayList.height)}</mask></defs><g mask="url(#${id})">`);
      }
      if (operation.kind === "group") {
        parts.push(`<g opacity="${operation.value.alpha}" style="isolation:isolate">`);
        appendOperations(operation.value.operations);
        parts.push("</g>");
      } else if (operation.kind === "path") {
        const p = operation.value;
        const prepared = p.strokeColor ? prepareStroke(p, Math.max(scaleX, scaleY)) : undefined;
        // SVG's native zero-length dash endpoints differ from PDF. Reuse the
        // PDF stroke contours, keeping the complete stroke as one vector fill.
        const outlineStroke = prepared && p.dashArray?.includes(0);
        const matrix = prepared && (prepared.matrix[0] !== 1 || prepared.matrix[1] !== 0 || prepared.matrix[2] !== 0 || prepared.matrix[3] !== 1)
          ? prepared.matrix : undefined;
        const inverse = matrix ? inverseStrokeMatrix(matrix) : undefined;
        if (p.storedSegments || p.storedDash) throw new Error("Stored PDF paths require the asynchronous raster driver");
        const pathData = svgPathData(p.segments, inverse ? 0 : displayList.height, inverse);
        const transformAttr = inverse && matrix
          ? ` transform="matrix(${matrix[0]} ${-matrix[1]} ${-matrix[2]} ${matrix[3]} ${matrix[4]} ${displayList.height - matrix[5]})"` : "";
        if (pathData) {
          const fill = p.fillColor
            ? `rgb(${Math.round(p.fillColor.r * 255)},${Math.round(p.fillColor.g * 255)},${Math.round(p.fillColor.b * 255)})`
            : "none";
          const stroke = p.strokeColor && prepared
            ? `rgb(${Math.round(p.strokeColor.r * 255)},${Math.round(p.strokeColor.g * 255)},${Math.round(p.strokeColor.b * 255)})`
            : "none";
          const fillRuleAttr = p.fillRule === "evenodd" ? ` fill-rule="evenodd"` : "";
          const fillOpacityAttr = p.fillAlpha !== undefined && p.fillAlpha < 1 ? ` fill-opacity="${p.fillAlpha}"` : "";
          const strokeOpacityAttr = p.strokeAlpha !== undefined && p.strokeAlpha < 1 ? ` stroke-opacity="${p.strokeAlpha}"` : "";
          const strokeWidthAttr =
            p.strokeWidth <= 0 && !matrix && !p.dashArray?.length
              ? ` stroke-width="1" vector-effect="non-scaling-stroke"`
              : ` stroke-width="${prepared?.width ?? p.strokeWidth}"`;
          const lineCapAttr =
            p.lineCap === 1 ? ` stroke-linecap="round"` : p.lineCap === 2 ? ` stroke-linecap="square"` : "";
          const lineJoinAttr =
            p.lineJoin === 1 ? ` stroke-linejoin="round"` : p.lineJoin === 2 ? ` stroke-linejoin="bevel"` : "";
          const miterLimitAttr =
            p.miterLimit !== undefined && p.miterLimit !== 10 ? ` stroke-miterlimit="${p.miterLimit}"` : "";
          const dashArrayAttr = !outlineStroke && prepared?.dashArray?.length ? ` stroke-dasharray="${prepared.dashArray.join(" ")}"` : "";
          const dashOffsetAttr = !outlineStroke && prepared?.dashPhase ? ` stroke-dashoffset="${prepared.dashPhase}"` : "";
          const labelAttr = original.kind === "glyph" ? ` aria-label="${escapeXmlText(original.value.unicode)}"` : "";
          if (!outlineStroke || p.fillColor) {
            parts.push(`  <path${labelAttr}${transformAttr} d="${pathData}" fill="${fill}"${fillRuleAttr}${fillOpacityAttr} stroke="${outlineStroke ? "none" : stroke}"${strokeOpacityAttr}${strokeWidthAttr}${lineCapAttr}${lineJoinAttr}${miterLimitAttr}${dashArrayAttr}${dashOffsetAttr}/>`);
          }
          if (outlineStroke) {
            const outlineScale = Math.max(scaleX, scaleY);
            const contours = strokeContours(p, displayList.height, outlineScale);
            const outlineData = contours.map(points => points.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x / outlineScale} ${y / outlineScale}`).join(" ") + " Z").join(" ");
            if (outlineData) parts.push(`  <path${labelAttr} d="${outlineData}" fill="${stroke}" fill-opacity="${p.strokeAlpha ?? 1}"/>`);
          }
        }
      } else if (operation.kind === "image") {
        parts.push(`  ${svgImage(operation.value, displayList.height)}`);
      }
      for (let i = 0; i < clips.length + imageClips.length + (softMask ? 1 : 0) + (blend ? 1 : 0); i++) parts.push("</g>");
    }
  };
  appendOperations(paintOperations(displayList));
  if (displayList.rotation || originX || originY || (displayList.userUnit ?? 1) !== 1) parts.push("</g>");
  parts.push("</g>");
  parts.push("</svg>\n");
  return parts.join("\n");
}

function *collectLeavesForRasterSteps(
  cosDoc: ReturnType<typeof parseCosDocument>,
  node: PdfCosNode | undefined,
  out: Array<{ ref: PdfCosRef; dict: PdfCosDict }> = [],
  visited = new Set<number>()
): Generator<void, Array<{ ref: PdfCosRef; dict: PdfCosDict }>, void> {
  let work = 0;
  if (!node) return out;
  let ref: PdfCosRef | undefined;
  if (node.kind === "ref") {
    if (visited.has(node.objectNumber)) return out;
    visited.add(node.objectNumber);
    ref = node;
  }
  const dict = cosDoc.resolveDict(node);
  if (!dict) return out;
  const kids = cosDoc.resolveArray(dictGet(dict, "Kids"));
  if (kids) {
    for (const k of kids.items) { if (++work % 16384 === 0) yield; yield* collectLeavesForRasterSteps(cosDoc, k, out, visited); }
  } else {
    out.push({ ref: ref ?? cosDoc.allocateObject(dict), dict });
  }
  return out;
}

export function *renderPdfPageToBitmapSteps(
  pdfBytes: Uint8Array | ParsedCosDocument,
  pageIndex = 0,
  options?: RenderToPngOptions
): Generator<void, RgbaBitmap, void> {
  const cos = pdfBytes instanceof Uint8Array ? parseCosDocument(pdfBytes) : pdfBytes;
  const catalog = cos.resolveDict(cos.rootRef);
  const leaves = (yield* collectLeavesForRasterSteps(cos, catalog ? dictGet(catalog, "Pages") : undefined));
  const leaf = leaves[pageIndex] ?? (pageIndex >= 1 ? leaves[pageIndex - 1] : undefined);
  if (!leaf) throw new Error(`Page index ${pageIndex} out of bounds`);
  const resolvedIndex = leaves.indexOf(leaf);
  const page = new PdfPage(cos, leaf.ref, leaf.dict, resolvedIndex);
  return page.renderToBitmap(options);
}

export function *renderPdfPageToPngSteps(
  pdfBytes: Uint8Array | ParsedCosDocument,
  pageIndex = 0,
  options?: RenderToPngOptions
): Generator<void, Uint8Array, void> {
  const bmp = (yield* renderPdfPageToBitmapSteps(pdfBytes, pageIndex, options));
  return (yield* encodeRgbaToPngSteps(bmp.width, bmp.height, bmp.data));
}

export function encodePng(
  bitmap: RgbaBitmap,
  dpi?: number,
  dpiY = dpi
): Uint8Array {
  const steps = encodePngSteps(bitmap, dpi, dpiY);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function decodePng(
  pngBytes: Uint8Array
): RgbaBitmap {
  const steps = decodePngSteps(pngBytes);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function encodeJpeg(
  bitmap: RgbaBitmap,
  quality = 90,
  colorSpace: "rgb" | "cmyk" | "gray" = "rgb",
  dpi = 72,
  dpiY = dpi,
  progressive = false,
  optimize = false
): Uint8Array {
  const steps = encodeJpegSteps(bitmap, quality, colorSpace, dpi, dpiY, progressive, optimize);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function encodePpm(
  bitmap: RgbaBitmap
): Uint8Array {
  const steps = encodePpmSteps(bitmap);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function encodePgm(
  bitmap: RgbaBitmap
): Uint8Array {
  const steps = encodePgmSteps(bitmap);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function encodeTiff(
  bitmap: RgbaBitmap,
  dpi: number | readonly [number, number] = 72,
  compression: TiffCompressionMode = "none",
  dpiY = typeof dpi === "number" ? dpi : dpi[1],
  grayscale = false,
  monochrome = false,
  cmyk = false,
  alpha = false
): Uint8Array {
  const steps = encodeTiffSteps(bitmap, dpi, compression, dpiY, grayscale, monochrome, cmyk, alpha);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function encodePbm(
  bitmap: RgbaBitmap
): Uint8Array {
  const steps = encodePbmSteps(bitmap);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function rotateRgbaBitmapQuarterTurns(
  bitmap: RgbaBitmap,
  degrees: number
): RgbaBitmap {
  const steps = rotateRgbaBitmapQuarterTurnsSteps(bitmap, degrees);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function cropRgbaBitmap(
  bitmap: RgbaBitmap,
  rect: PdfCropRect
): RgbaBitmap {
  const steps = cropRgbaBitmapSteps(bitmap, rect);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function encodeRgbaToPng(
  width: number,
  height: number,
  rgba: Uint8Array
): Uint8Array {
  const steps = encodeRgbaToPngSteps(width, height, rgba);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

function strokeContours(
  path: PdfEvaluatedPath,
  pageHeight: number,
  scale: number,
  originX = 0,
  originY = 0
): StrokePoint[][] {
  const points = strokeContourPoints(path, pageHeight, scale, originX, originY);
  const contours: StrokePoint[][] = []; let contour: StrokePoint[] = [];
  for (const point of points) {
    if (point === null) continue;
    if (point) contour.push(point);
    else {contours.push(contour); contour = [];}
  }
  return contours;
}

function renderSoftMask(
  mask: PdfSoftMask,
  displayList: PdfDisplayList,
  scale: number
): RgbaBitmap {
  const steps = renderSoftMaskSteps(mask, displayList, scale);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function renderDisplayListToBitmap(
  displayList: PdfDisplayList,
  options: RenderToPngOptions = {}
): RgbaBitmap {
  const steps = renderDisplayListToBitmapSteps(displayList, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function renderDisplayListToPng(
  displayList: PdfDisplayList,
  options: RenderToPngOptions = {}
): Uint8Array {
  const steps = renderDisplayListToPngSteps(displayList, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

function escapeXmlText(
  str: string
): string {
  const steps = escapeXmlTextSteps(str);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

function svgImage(
  image: PdfEvaluatedImage,
  pageHeight: number
): string {
  const steps = svgImageSteps(image, pageHeight);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

function svgPathData(
  segments: readonly PdfPathSegment[],
  height: number,
  matrix?: readonly number[]
): string {
  const steps = svgPathDataSteps(segments, height, matrix);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function renderDisplayListToSvg(
  displayList: PdfDisplayList,
  options: RenderToPngOptions & PdfSvgDimensions = {}
): string {
  const steps = renderDisplayListToSvgSteps(displayList, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function renderPdfPageToBitmap(
  pdfBytes: Uint8Array | ParsedCosDocument,
  pageIndex = 0,
  options?: RenderToPngOptions
): RgbaBitmap {
  const steps = renderPdfPageToBitmapSteps(pdfBytes, pageIndex, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function renderPdfPageToPng(
  pdfBytes: Uint8Array | ParsedCosDocument,
  pageIndex = 0,
  options?: RenderToPngOptions
): Uint8Array {
  const steps = renderPdfPageToPngSteps(pdfBytes, pageIndex, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export interface PdfSvgPathPaintOptions {
  readonly scale?: number;
  readonly chunkBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxSegments?: number;
  readonly maxDashEntries?: number;
  readonly signal?: AbortSignal;
}

/** Stream a path/glyph's SVG paint elements. Clip/mask/blend wrappers belong to
 * the enclosing compositor. Caller-backed paths and dashes remain descriptors;
 * zero-length dash contours are emitted without collecting their point arrays. */
export async function* encodeSvgPathPaintChunks(original: Extract<PdfPaintOperation, {kind:"path"|"glyph"}>, pageHeight: number,
  options: PdfSvgPathPaintOptions = {}): AsyncGenerator<Uint8Array, void, void> {
  const {signal}=options;signal?.throwIfAborted();const chunkBytes=options.chunkBytes??16384,maximum=options.maxOutputBytes??Infinity,scale=options.scale??1;
  if(!Number.isSafeInteger(chunkBytes)||chunkBytes<1)throw new RangeError("Invalid SVG paint chunk size");
  for(const value of [maximum,options.maxSegments??Infinity,options.maxDashEntries??Infinity])if(value!==Infinity&&(!Number.isSafeInteger(value)||value<0))throw new RangeError("Invalid SVG paint limit");
  if(!Number.isFinite(scale)||scale<=0)throw new RangeError("Invalid SVG paint scale");
  if(original.kind==="glyph"&&(original.value.renderMode===3||(!original.value.outline&&!original.value.unicode.trim())))return;
  const p=original.kind==="glyph"?glyphPaint(original.value):original.value;
  const segmentCount=p.storedSegments?.count??p.segments.length,dashCount=p.storedDash?.length??p.dashArray?.length??0;
  if(!Number.isSafeInteger(segmentCount)||segmentCount<0||!Number.isSafeInteger(dashCount)||dashCount<0)throw new RangeError("Invalid SVG paint record count");
  if(segmentCount>(options.maxSegments??Infinity)||dashCount>(options.maxDashEntries??Infinity))throw new PdfError("E_LIMIT","SVG paint record limit exceeded");
  if(!segmentCount)return;
  let emitted=0,work=0;const encoder=new TextEncoder();
  function* bytes(bytes:Uint8Array){if(bytes.length>maximum-emitted||!Number.isSafeInteger(emitted+bytes.length))throw new PdfError("E_LIMIT","SVG paint output byte limit exceeded");emitted+=bytes.length;for(let at=0;at<bytes.length;at+=chunkBytes){signal?.throwIfAborted();yield bytes.slice(at,at+chunkBytes);}}
  function* text(value:string){for(let at=0;at<value.length;){let end=Math.min(at+2048,value.length);if(end<value.length&&value.charCodeAt(end-1)>=0xd800&&value.charCodeAt(end-1)<=0xdbff)end--;yield* bytes(encoder.encode(value.slice(at,end)));at=end;}}
  async function checkpoint(){signal?.throwIfAborted();if(++work%64===0){await new Promise<void>(resolve=>setTimeout(resolve,0));signal?.throwIfAborted();}}
  async function* dashes(factor:number){
    if(!p.storedDash){for(const value of p.dashArray??[]){await checkpoint();yield value*factor;}return;}
    const source=p.storedDash;if(!Number.isSafeInteger(source.position)||source.position<0||!Number.isSafeInteger(source.position+dashCount*8))throw new RangeError("Invalid SVG dash position");
    for(let at=0;at<dashCount;at+=512){await checkpoint();const length=Math.min(512,dashCount-at)*8,data=(await source.storage.read(source.position+at*8,length,signal?{signal}:undefined)).slice();if(data.length!==length)throw new Error("Incomplete SVG dash pattern");const view=new DataView(data.buffer,data.byteOffset,data.length);for(let i=0;i<length;i+=8){await checkpoint();yield view.getFloat64(i,true)*factor;}}
  }
  const prepared=p.strokeColor?prepareStroke(p,scale):undefined;let outlineStroke=false;
  if(prepared)for await(const value of dashes(1)){if(value===0){outlineStroke=true;break;}}
  const matrix=prepared&&(prepared.matrix[0]!==1||prepared.matrix[1]!==0||prepared.matrix[2]!==0||prepared.matrix[3]!==1)?prepared.matrix:undefined,inverse=matrix?inverseStrokeMatrix(matrix):undefined;
  const transform=inverse&&matrix?` transform="matrix(${matrix[0]} ${-matrix[1]} ${-matrix[2]} ${matrix[3]} ${matrix[4]} ${pageHeight-matrix[5]})"`:"";
  const fill=p.fillColor?`rgb(${Math.round(p.fillColor.r*255)},${Math.round(p.fillColor.g*255)},${Math.round(p.fillColor.b*255)})`:"none",stroke=p.strokeColor&&prepared?`rgb(${Math.round(p.strokeColor.r*255)},${Math.round(p.strokeColor.g*255)},${Math.round(p.strokeColor.b*255)})`:"none";
  const label=original.kind==="glyph"?` aria-label="${escapeXmlText(original.value.unicode)}"`:"";
  let painted=false;
  if(!outlineStroke||p.fillColor){
    painted=true;yield* text(`  <path${label}${transform} d="`);
    for await(const chunk of encodeSvgPathDataChunks(p.storedSegments??p.segments,inverse?0:pageHeight,{...options,...(inverse?{matrix:inverse}:{})}))yield* bytes(chunk);
    yield* text(`" fill="${fill}"${p.fillRule==="evenodd"?' fill-rule="evenodd"':""}${p.fillAlpha!==undefined&&p.fillAlpha<1?` fill-opacity="${p.fillAlpha}"`:""} stroke="${outlineStroke?"none":stroke}"${p.strokeAlpha!==undefined&&p.strokeAlpha<1?` stroke-opacity="${p.strokeAlpha}"`:""}`);
    yield* text(p.strokeWidth<=0&&!matrix&&!dashCount?' stroke-width="1" vector-effect="non-scaling-stroke"':` stroke-width="${prepared?.width??p.strokeWidth}"`);
    yield* text(`${p.lineCap===1?' stroke-linecap="round"':p.lineCap===2?' stroke-linecap="square"':""}${p.lineJoin===1?' stroke-linejoin="round"':p.lineJoin===2?' stroke-linejoin="bevel"':""}${p.miterLimit!==undefined&&p.miterLimit!==10?` stroke-miterlimit="${p.miterLimit}"`:""}`);
    if(!outlineStroke&&prepared&&dashCount){yield* text(' stroke-dasharray="');let first=true;const factor=p.storedDash?prepared.storedDashScale:1;
      if(p.storedDash){for await(const value of dashes(factor)){yield* text(`${first?"":" "}${value}`);first=false;}}
      else for(const value of prepared.dashArray??[]){await checkpoint();yield* text(`${first?"":" "}${value}`);first=false;}
      yield* text('"');}
    if(!outlineStroke&&prepared?.dashPhase)yield* text(` stroke-dashoffset="${prepared.dashPhase}"`);
    yield* text('/>');
  }
  if(outlineStroke){
    const io:RasterImageInput={signal},iterator=strokeContourPoints(p,pageHeight,scale,0,0,0,0,io)[Symbol.iterator]();let firstPoint=true,started=false,contours=0;
    try{for(;;){await checkpoint();const next=iterator.next();if(next.done)break;if(io.pathRequest){const request=io.pathRequest;io.pathRequest=undefined;await request();}const point=next.value;if(point===null)continue;
      if(!started){yield* text(`${painted?"\n":""}  <path${label} d="`);started=true;}
      if(firstPoint&&contours)yield* text(" ");
      if(point){yield* text(`${firstPoint?"M":" L"} ${point[0]/scale} ${point[1]/scale}`);firstPoint=false;}
      else{yield* text(" Z");firstPoint=true;contours++;}
    }}finally{iterator.return?.();}
    if(started)yield* text(`" fill="${stroke}" fill-opacity="${p.strokeAlpha??1}"/>`);
  }
}

export interface PdfSvgSoftMaskOptions extends Omit<PdfRetainedPngOptions,"alpha"> {
  readonly scale?: number;
  readonly tileSize?: number;
  /** Tile and range-driver scratch; nested compositor surfaces have separate ownership. */
  readonly maxPixelWorkingBytes?: number;
}

/** Encode an SVG mask image without a page-sized resident surface. Retain mask
 * operations in caller backing, rasterize bounded windows, and translate linear
 * PNG reads to the staged tile layout. The caller owns input operation storage. */
export async function* encodeSvgSoftMaskChunks(mask:PdfSoftMask,page:Pick<PdfDisplayList,"width"|"height"|"origin">,
  storage:PdfIndexStorage,options:PdfSvgSoftMaskOptions={}):AsyncGenerator<Uint8Array,void,void>{
  const {signal}=options;signal?.throwIfAborted();
  const scale=options.scale??1,tileSize=options.tileSize??128,chunkBytes=options.chunkBytes??65536,maximum=options.maxPixelWorkingBytes??Infinity;
  if(!Number.isFinite(scale)||scale<=0||!Number.isSafeInteger(tileSize)||tileSize<1||!Number.isSafeInteger(chunkBytes)||chunkBytes<1
    ||(maximum!==Infinity&&(!Number.isSafeInteger(maximum)||maximum<0)))throw new RangeError("Invalid SVG soft mask limits");
  const width=Math.max(1,Math.ceil(page.width*scale)),height=Math.max(1,Math.ceil(page.height*scale)),scratch=defaultStorageCacheBytes+tileSize*tileSize*4+chunkBytes*5;
  if(![width,height,width*height*4,scratch].every(Number.isSafeInteger)||scratch>maximum)throw new PdfError("E_LIMIT","SVG soft mask working byte limit exceeded");
  const shared=new PdfStagingStorage(storage,options.maxStagingBytes);let source:PdfFileSource|undefined,failed=false;
  if(width*height*4>shared.maxBytes)throw new PdfError("E_LIMIT","SVG soft mask staging byte limit exceeded");
  async function* tiles(){
    let work=0;
    for(let y=0;y<height;y+=tileSize)for(let x=0;x<width;x+=tileSize){
      signal?.throwIfAborted();if(++work%32===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
      const bitmap=await renderOperationStreamWindow({width:page.width,height:page.height,origin:page.origin},async function*(){
        if(mask.storedOperations)yield* readStoredOperations(mask.storedOperations,signal);else yield* mask.operations;
      },{x,y,width:Math.min(tileSize,width-x),height:Math.min(tileSize,height-y)},{scale,transparent:true,...(signal?{signal}:{})});
      for(const ignored of applySoftMaskPixelsSteps(mask,bitmap,page,scale,{x,y,width:bitmap.width,height:bitmap.height})){void ignored;await new Promise<void>(resolve=>setTimeout(resolve,0));signal?.throwIfAborted();}
      yield bitmap.data;
    }
  }
  try{
    source=await PdfFileSource.fromStream(shared.fs,shared.directory,tiles(),{ ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}),chunkBytes,...(signal?{signal}:{})});
    const pixels={allocate(){throw new Error("Read-only SVG mask pixels");},async write(){throw new Error("Read-only SVG mask pixels");},async read(position:number,length:number){
      signal?.throwIfAborted();const result=new Uint8Array(length);let used=0;
      while(used<length){
        signal?.throwIfAborted();const pixel=Math.floor((position+used)/4),channel=(position+used)%4,x=pixel%width,y=Math.floor(pixel/width),tx=Math.floor(x/tileSize)*tileSize,ty=Math.floor(y/tileSize)*tileSize;
        const tw=Math.min(tileSize,width-tx),th=Math.min(tileSize,height-ty),offset=(ty*width+tx*th+(y-ty)*tw+x-tx)*4+channel,take=Math.min(length-used,(tx+tw-x)*4-channel);
        const data=await source!.read(offset,take,signal);if(data.length!==take)throw new PdfError("E_PARSE","Incomplete staged SVG mask pixels");result.set(data,used);used+=take;
      }
      return result;
    }};
    const [originX,originY]=page.origin??[0,0];
    yield* encodeSvgImageChunks({name:"SoftMask",width,height,storedRgba:{storage:pixels,position:0},matrix:[page.width,0,0,page.height,originX,originY],colorSpace:"DeviceGray",bitsPerComponent:8},page.height,shared,options);
  }catch(error){failed=true;throw error;}
  finally{try{await source?.close();}catch(error){if(!failed)await Promise.reject(error);}}
}

export interface PdfRetainedSvgOptions extends PdfSvgDimensions, Omit<PdfRetainedPixelOptions,"imageStorage"|"pathStorage">, Omit<PdfSvgPathPaintOptions,"scale"> {
  readonly maxOperations?: number;
}

/** Full retained SVG composition. Geometry, clips, group captures, masks and
 * image pixels remain caller-backed; only the current paint is resident. */
export async function* renderRetainedPageToSvg(page:PdfRetainedPage,storage:PdfIndexStorage,
  options:PdfRetainedSvgOptions={}):AsyncGenerator<Uint8Array,void,void>{
  const {signal}=options;signal?.throwIfAborted();const chunkBytes=options.chunkBytes??16384,maximum=options.maxOutputBytes??Infinity,maxOperations=options.maxOperations??Infinity;
  if(!Number.isSafeInteger(chunkBytes)||chunkBytes<1)throw new RangeError("Invalid retained SVG chunk size");
  for(const n of [maximum,maxOperations])if(n!==Infinity&&(!Number.isSafeInteger(n)||n<0))throw new RangeError("Invalid retained SVG limit");
  const shared=new PdfStagingStorage(storage,options.maxStagingBytes),attributes=await page.attributes(),[x0,y0,x1,y1]=attributes.mediaBox;
  const geometry={width:Math.abs(x1-x0),height:Math.abs(y1-y0),origin:[Math.min(x0,x1),Math.min(y0,y1)] as const,rotation:attributes.rotation,userUnit:attributes.userUnit,
    cropBox:[attributes.cropBox[0]-Math.min(x0,x1),attributes.cropBox[1]-Math.min(y0,y1),attributes.cropBox[2]-Math.min(x0,x1),attributes.cropBox[3]-Math.min(y0,y1)] as const};
  const frame=svgPageStart(geometry,options),scale=Math.max(frame.scaleX,frame.scaleY);
  if(!Number.isFinite(scale)||scale<=0)throw new RangeError("Invalid retained SVG scale");
  let backing=new PagedStorage({ ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}),fs:shared.fs,cwd:shared.directory,env:{},signal:signal??new AbortController().signal}),ids=new IntegerTable(backing);
  const evaluation={...options,imageStorage:backing};let failed=false,emitted=0,operations=0,clipId=0;
  const encoder=new TextEncoder();
  function* emit(bytes:Uint8Array){if(bytes.length>maximum-emitted||!Number.isSafeInteger(emitted+bytes.length))throw new PdfError("E_LIMIT","SVG output byte limit exceeded");emitted+=bytes.length;for(let at=0;at<bytes.length;at+=chunkBytes){signal?.throwIfAborted();yield bytes.slice(at,at+chunkBytes);}}
  function* text(value:string){yield* emit(encoder.encode(value));}
  function* line(value:string){yield* text(`\n${value}`);}
  async function* paints(){for await(const event of page.evaluateSteps(shared,evaluation)){signal?.throwIfAborted();if(!event.captured)yield event.operation;}}
  async function* paintStream(input:AsyncIterable<PdfPaintOperation>|Iterable<PdfPaintOperation>):AsyncGenerator<Uint8Array,void,void>{
    for await(const original of input){
      signal?.throwIfAborted();if(++operations>maxOperations)throw new PdfError("E_LIMIT","SVG paint operation limit exceeded");if(operations%64===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
      if(original.kind==="glyph"&&(original.value.renderMode===3||(!original.value.outline&&!original.value.unicode.trim())))continue;
      const blend=pdfBlendModeToCss(original.value.blendMode),mask=original.value.softMask;let wrappers=0;
      if(blend){yield* line(`<g style="mix-blend-mode:${blend}">`);wrappers++;}
      if(mask){
        if(mask.retainedId===undefined)throw new PdfError("E_PARSE","Retained mask omitted its evaluation identity");
        let id=await ids.get(BigInt(mask.retainedId));
        if(id===undefined){id=BigInt(clipId++);await ids.set(BigInt(mask.retainedId),id);
          yield* line(`<defs><mask id="soft-mask-${id}" maskUnits="userSpaceOnUse" x="${frame.originX}" y="${-frame.originY}" width="${geometry.width}" height="${geometry.height}" style="mask-type:alpha">`);
          for await(const bytes of encodeSvgSoftMaskChunks(mask,geometry,shared,{...options,scale,chunkBytes}))yield* emit(bytes);
          yield* text('</mask></defs>');
        }
        yield* line(`<g mask="url(#soft-mask-${id})">`);wrappers++;
      }
      async function* clips(){yield* original.value.clipPaths??[];if(original.value.storedClipPaths)yield* readStoredClips(original.value.storedClipPaths,signal);}
      for await(const clip of clips()){
        const id=clipId++,record="segments" in clip?clip:{segments:clip,fillRule:"nonzero" as const};
        yield* line(`<defs><clipPath id="text-clip-${id}" clipPathUnits="userSpaceOnUse"><path d="`);
        for await(const bytes of encodeSvgPathDataChunks("storedSegments" in record&&record.storedSegments?record.storedSegments:record.segments,geometry.height,options))yield* emit(bytes);
        yield* text(`" clip-rule="${record.fillRule}"/></clipPath></defs><g clip-path="url(#text-clip-${id})">`);wrappers++;
      }
      for(const image of original.value.clipImages??[]){const id=clipId++;
        yield* line(`<defs><mask id="image-clip-${id}" maskUnits="userSpaceOnUse" x="${frame.originX}" y="${-frame.originY}" width="${geometry.width}" height="${geometry.height}" style="mask-type:alpha">`);
        for await(const bytes of encodeSvgImageChunks(image,geometry.height,shared,options))yield* emit(bytes);
        yield* text(`</mask></defs><g mask="url(#image-clip-${id})">`);wrappers++;
      }
      if(original.kind==="group"){
        yield* line(`<g opacity="${original.value.alpha}" style="isolation:isolate">`);
        yield* paintStream(original.value.storedOperations?readStoredOperations(original.value.storedOperations,signal):original.value.operations);
        yield* line('</g>');
      }else if(original.kind==="image"){
        yield* line('  ');for await(const bytes of encodeSvgImageChunks(original.value,geometry.height,shared,options))yield* emit(bytes);
      }else{let first=true;for await(const bytes of encodeSvgPathPaintChunks(original,geometry.height,{...options,scale})){if(first){yield* text('\n');first=false;}yield* emit(bytes);}}
      for(let i=0;i<wrappers;i++)yield* line('</g>');
    }
  }
  try{
    let backdrop=false;
    let inspected=0;
    for await(const operation of paints()){if(++inspected>maxOperations)throw new PdfError("E_LIMIT","SVG paint operation limit exceeded");if(operationEffects(operation)&4){backdrop=true;break;}if(inspected%64===0){await new Promise<void>(resolve=>setTimeout(resolve,0));signal?.throwIfAborted();}}
    await backing.close();backing=new PagedStorage({ ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}),fs:shared.fs,cwd:shared.directory,env:{},signal:signal??new AbortController().signal});ids=new IntegerTable(backing);evaluation.imageStorage=backing;
    if(backdrop){
      const image=await renderRetainedPagePixels(page,shared,{...evaluation,scale:options.scale??(options.dpi?options.dpi/72:1)});
      let pixels:PdfFileSource|undefined,pixelFailed=false;
      try{
        pixels=await PdfFileSource.fromStream(shared.fs,shared.directory,image.pixels,{ ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}),chunkBytes,...(signal?{signal}:{})});
        yield* text(`<svg xmlns="http://www.w3.org/2000/svg" width="${options.dimensionUnit === "pt" ? `${frame.pointWidth}pt` : image.width}" height="${options.dimensionUnit === "pt" ? `${frame.pointHeight}pt` : image.height}" viewBox="0 0 ${image.width} ${image.height}">`);
        for await(const bytes of encodeSvgImageChunks({name:"PageComposite",width:image.width,height:image.height,storedRgba:{position:0,storage:{allocate(){throw Error("Read-only composite pixels");},async write(){throw Error("Read-only composite pixels");},read:(position,length)=>pixels!.read(position,length,signal)}},matrix:[image.width,0,0,image.height,0,0],colorSpace:"DeviceRGB",bitsPerComponent:8},image.height,shared,{...options,chunkBytes}))yield* emit(bytes);
        yield* text('</svg>\n');
      }catch(error){pixelFailed=true;throw error;}finally{try{await pixels?.close();}catch(error){if(!pixelFailed)await Promise.reject(error);}}
      return;
    }
    yield* text(frame.parts.join('\n'));yield* paintStream(paints());
    if(geometry.rotation||frame.originX||frame.originY||(geometry.userUnit??1)!==1)yield* line('</g>');
    yield* line('</g>');yield* line('</svg>\n');
  }catch(error){failed=true;throw error;}
  finally{try{await backing.close();}catch(error){if(!failed)await Promise.reject(error);}}
}
