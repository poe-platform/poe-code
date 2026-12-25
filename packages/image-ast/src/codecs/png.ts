import { PngPalette } from "./png-palette.js";
import { GifPalette } from "./gif-output-parts.js";
import {pngMetadataSteps} from "./png-metadata.js";
import {PNG_SIGNATURE, excludePngChunk, validPngTransparencyLength, pngCrc32, makeChunk, gammaChunk, chromaticityChunk, backgroundChunk, canvasChunk, iccChunk, pngIccCompatible, xmpChunk, textChunks, rawProfileChunks} from "./png-chunks.js";
import { createByteCodec, transformBytes, ByteCodecError } from "@poe-code/compression";
import {pngPasses, filterPngRow, RustPngRowDecoder, writePngPixels} from "safe-bash-byte-codec-engine";

function inflatePngIdat(compressed: Uint8Array, target: Uint8Array): Uint8Array {
  const codec = createByteCodec({ direction: "decode", format: "zlib-or-gzip" });
  let written = 0;
  const overflow: Uint8Array[] = [];
  try {
    for (const chunk of codec.push(compressed, true)) {
      const take = Math.min(chunk.length, Math.max(0, target.length - written));
      target.set(chunk.subarray(0, take), Math.min(written, target.length));
      if (take < chunk.length) overflow.push(chunk.subarray(take));
      written += chunk.length;
    }
  } finally { codec.close(); }
  if (!overflow.length) return target.subarray(0, written);
  const output = new Uint8Array(written);
  output.set(target);
  let offset = target.length;
  for (const chunk of overflow) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}

import type { RgbaImage } from "../ast.js";
import { buildExifApp1Segment } from "./exif.js";


export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

export function readPngMetadata(bytes:Uint8Array) {
  const steps=pngMetadataSteps(bytes.length);let next=steps.next();
  while(!next.done)next=steps.next(bytes.subarray(next.value.position,next.value.position+next.value.length));
  return next.value;
}

export function decodePngImage(bytes: Uint8Array): RgbaImage {
  const meta = readPngMetadata(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = meta.width;
  const height = meta.height;
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }

  let bitDepth = 8;
  let colorType = 6;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idatChunks: Uint8Array[] = [];

  let pos = 8;
  while (pos + 8 <= bytes.length) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(
      bytes[pos + 4]!,
      bytes[pos + 5]!,
      bytes[pos + 6]!,
      bytes[pos + 7]!
    );
    const dataStart = pos + 8;
    if (dataStart + len + 4 > bytes.length) throw new Error("Truncated PNG chunk");
    if (pngCrc32(bytes.subarray(pos + 4, dataStart + len)) !== view.getUint32(dataStart + len, false)) {
      if ((bytes[pos + 4]! & 32) === 0) throw new Error(`PNG ${type} CRC mismatch`);
      pos = dataStart + len + 4;
      continue;
    }
    if ((bytes[pos + 4]! & 32) === 0 && type !== "IHDR" && type !== "PLTE" && type !== "IDAT" && type !== "IEND") {
      throw new Error(`PNG unhandled critical chunk ${type}`);
    }
    const chunk = bytes.subarray(dataStart, dataStart + len);
    if (type === "IHDR" && len >= 13) {
      bitDepth = chunk[8]!;
      colorType = chunk[9]!;
    } else if (type === "PLTE") {
      palette = chunk;
    } else if (type === "tRNS") {
      if (idatChunks.length === 0 && validPngTransparencyLength(colorType, len, palette?.length)) trns ??= chunk;
    } else if (type === "IDAT") {
      idatChunks.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    pos = dataStart + len + 4;
  }

  const totalIdat = idatChunks.reduce((sum, c) => sum + c.length, 0);
  const compressed = idatChunks.length === 1 ? idatChunks[0]! : new Uint8Array(totalIdat);
  if (idatChunks.length !== 1) {
    let offset = 0;
    for (const c of idatChunks) {
      compressed.set(c, offset);
      offset += c.length;
    }
  }

  const samplesPerPixel =
    colorType === 6 ? 4 : colorType === 4 ? 2 : colorType === 2 ? 3 : 1;
  const bitsPerPixel = samplesPerPixel * bitDepth;
  const bytesPerPixel = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const directRgbaInPlace = !meta.isProgressive && bitDepth === 8 && colorType === 6 && !trns;
  const directRgbInPlace = !meta.isProgressive && bitDepth === 8 && colorType === 2 && !trns && width >= 1;
  const expectedScanlineBytes = meta.isProgressive
    ? height * (1 + Math.ceil((width * bitsPerPixel) / 8)) + height * 8
    : height * (1 + Math.ceil((width * bitsPerPixel) / 8));
  let rgba: Uint8Array = directRgbInPlace
    ? new Uint8Array(width * height * 4)
    : directRgbaInPlace
      ? new Uint8Array(expectedScanlineBytes)
      : new Uint8Array(width * height * 4);
  const pngIndices = colorType === 3 ? new Uint8Array(width * height) : undefined;
  const data16 = bitDepth === 16 ? new Uint16Array(width * height * 4) : undefined;
  const inflateTarget = (directRgbInPlace || directRgbaInPlace)
    ? rgba
    : new Uint8Array(expectedScanlineBytes);
  const inflated = inflatePngIdat(compressed, inflateTarget);
  if (idatChunks.length !== 1 && typeof (compressed.buffer as any).transfer === "function") {
    try { (compressed.buffer as any).transfer(0); } catch { /* Buffer detachment is best-effort; ordinary garbage collection remains available. */ }
  }

  const decodePass = (
    subW: number,
    subH: number,
    inOffset: number,
    x0: number,
    y0: number,
    dx: number,
    dy: number
  ): number => {
    if (subW <= 0 || subH <= 0) return inOffset;
    const rowBytes = Math.ceil((subW * bitsPerPixel) / 8);
    if (inOffset + subH * (1 + rowBytes) > inflated.length) throw new Error("Truncated PNG image data");
    const rawData = inflated.subarray(inOffset, inOffset + subH * rowBytes);
    let curOffset = inOffset;

    for (let y = 0; y < subH; y++) {
      const filterType = inflated[curOffset++] ?? 0;
      if (filterType > 4) throw new Error(`Invalid PNG row filter: ${filterType}`);
      const dstRowOffset = y * rowBytes;
      inflated.copyWithin(inOffset + dstRowOffset, curOffset, curOffset + rowBytes);
      curOffset += rowBytes;
      const decoder = new RustPngRowDecoder(bytesPerPixel, filterType);
      try {
        decoder.push(rawData.subarray(dstRowOffset, dstRowOffset + rowBytes),
          rawData.subarray(Math.max(0, dstRowOffset - rowBytes), dstRowOffset));
      } finally { decoder.close(); }
    }

    if (directRgbaInPlace) {
      rgba = rawData;
      return curOffset;
    }
    if (directRgbInPlace) {
      if (inflated.buffer !== rgba.buffer) {
        rgba.set(rawData, 0);
      }
      for (let end = width * height; end > 0;) {
        const start = Math.max(0, end - 4096);
        writePngPixels(rgba.subarray(start * 3, end * 3), rgba.subarray(start * 4, end * 4), 8, 2);
        end = start;
      }
      return curOffset;
    }
    for (let y = 0; y < subH; y++) {
      const rowStart = y * rowBytes;
      const dstY = y0 + y * dy;
      const outputStart = (dstY * width + x0) * 4;
      const outputEnd = outputStart + ((subW - 1) * dx + 1) * 4;
      writePngPixels(rawData.subarray(rowStart, rowStart + rowBytes), rgba.subarray(outputStart, outputEnd),
        bitDepth, colorType, palette, trns, data16?.subarray(outputStart, outputEnd), dx);
      if (pngIndices) for (let x = 0; x < subW; x++) {
        pngIndices[outputStart / 4 + x * dx] = (rawData[rowStart + ((x * bitDepth) >>> 3)]! >>> (8 - bitDepth - x * bitDepth % 8)) & ((1 << bitDepth) - 1);
      }
    }
    return curOffset;
  };

  let consumed = 0;
  for (const {x, y, dx, dy, width: w, height: h} of pngPasses(width, height, !!meta.isProgressive)) {
    consumed = decodePass(w, h, consumed, x, y, dx, dy);
  }
  const decodeWarnings = inflated.length > consumed ? [...(meta.decodeWarnings ?? []), "IDAT: Too much image data"] : meta.decodeWarnings;
  if (rgba.buffer !== inflated.buffer && typeof (inflated.buffer as any).transfer === "function") {
    try { (inflated.buffer as any).transfer(0); } catch { /* Buffer detachment is best-effort; ordinary garbage collection remains available. */ }
  } else if (rgba.byteOffset === 0 && rgba.byteLength < rgba.buffer.byteLength && typeof (rgba.buffer as any).transfer === "function") {
    try { rgba = new Uint8Array((rgba.buffer as any).transfer(rgba.byteLength)); } catch { /* Buffer resize is best-effort. */ }
  }

  return {
    width,
    height,
    data: rgba,
    ...(pngIndices && palette ? { pngIndices, pngPalette: { bytes: palette.slice(), depth: bitDepth, ...(trns ? { transparency: trns.slice() } : {}) } } : {}),
    ...(meta.isPalette ? {isPalette: true} : {}),
    ...(data16 ? { data16 } : {}),
    format: "png",
    space: colorType === 0 && trns ? "srgb" : meta.space,
    channels: colorType === 0 && trns ? 4 : meta.channels,
    depth: meta.depth,
    ...(meta.bitsPerSample === undefined ? {} : {bitsPerSample: meta.bitsPerSample}),
    ...(meta.backgroundColor === undefined ? {} : {backgroundColor: meta.backgroundColor}),
    density: meta.density,
    ...(meta.renderingIntent === undefined ? {} : {renderingIntent: meta.renderingIntent}),
    ...(meta.gamma === undefined ? {} : {gamma: meta.gamma}),
    ...(meta.magickColorspace === undefined ? {} : {magickColorspace: meta.magickColorspace}),
    ...(meta.chromaticity === undefined ? {} : {chromaticity: meta.chromaticity}),
    ...(meta.resolution ? {resolution: meta.resolution} : {}),
    hasAlpha: meta.hasAlpha,
    ...(meta.virtualCanvas === undefined ? {} : {virtualCanvas: meta.virtualCanvas}),
    ...(decodeWarnings === undefined ? {} : {decodeWarnings}),
    ...(meta.properties === undefined ? {} : {properties: meta.properties}),
    ...(meta.icc === undefined ? {} : {icc: meta.icc}),
    ...(meta.exif === undefined ? {} : {exif: meta.exif}),
    ...(meta.app1 === undefined ? {} : {app1: meta.app1}),
    ...(meta.photoshop === undefined ? {} : {photoshop: meta.photoshop}),
    ...(meta.iptc === undefined ? {} : {iptc: meta.iptc}),
    ...(meta.xmp === undefined ? {} : {xmp: meta.xmp}),
    ...(meta.orientation !== undefined ? { orientation: meta.orientation } : {}),
    ...(meta.isProgressive !== undefined ? { isProgressive: meta.isProgressive } : {})
  };
}


export function encodePngImage(
  img: RgbaImage,
  options?: {
    readonly synthesizeExif?: boolean;
    readonly compressionLevel?: number;
    readonly density?: number;
    readonly orientation?: number;
    readonly omitPngResolution?: boolean;
    readonly pngExcludeChunks?: readonly string[];
    readonly pngKeepXmp?: boolean;
    readonly pngPreserveColormap?: boolean | undefined;
    readonly pngInterlace?: boolean | undefined;
    readonly pngPrediction?: number | undefined;
    readonly pngBitDepth?: 1 | 2 | 4 | 8 | 16 | undefined;
    readonly onPngBitDepthFallback?: (() => void) | undefined;
    readonly onPngWarning?: ((message: string) => void) | undefined;
    readonly pngColorType?: 0 | 2 | 3 | 4 | 6 | undefined;
    readonly pngCoder?: "png00" | "png8" | "png24" | "png32" | "png48" | "png64" | undefined;
    readonly forceOpaque?: boolean;
    readonly consumeInput?: boolean;
    readonly palette?: boolean;
  }
): Uint8Array {
  const { width, height } = img;
  let data = img.data;
  const defaultCoder = options?.pngCoder === "png00" ? undefined : options?.pngCoder;
  const defaultDepth = defaultCoder === "png48" || defaultCoder === "png64" ? 16 : defaultCoder ? 8 : undefined;
  // Explicit layouts override truecolor coders, except native's unsupported
  // gray-alpha and 16-bit indexed combinations, which retain the coder layout.
  const requestedColor = defaultCoder && (defaultCoder === "png8" || options?.pngColorType === 4 || options?.pngColorType === 3 && (options?.pngBitDepth ?? defaultDepth) === 16) ? undefined : options?.pngColorType;
  const coder = requestedColor === undefined ? defaultCoder : undefined;
  let bitDepth = requestedColor === 3 || coder === "png8" ? 8 : options?.pngBitDepth ?? defaultDepth;
  const density = options?.density ?? img.density ?? 72;
  const resolution = options?.density === undefined ? img.resolution : undefined;
  const scale = resolution?.unit === "inch" ? 1 / 0.0254 : resolution?.unit === "cm" ? 100 : 1;
  let hasAlpha = Boolean(img.hasAlpha || img.channels === 4 || img.channels === 2);
  if (requestedColor === 0 || requestedColor === 2 || coder === "png24" || coder === "png48" || options?.forceOpaque) {
    hasAlpha = false;
  } else if (!hasAlpha) {
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! < 255) {
        hasAlpha = true;
        break;
      }
    }
  }

  if (requestedColor === 4 || requestedColor === 6 || coder === "png32" || coder === "png64") hasAlpha = true;
  let isBw = !coder && requestedColor !== 2 && requestedColor !== 3 && requestedColor !== 6 && (img.space === "b-w" || img.channels === 1 || img.channels === 2);
  if (requestedColor === 0 && !isBw) {
    const samples = img.data16 ?? data;
    isBw = true;
    for (let i = 0; isBw && i < samples.length; i += 4) isBw = samples[i] === samples[i + 1] && samples[i] === samples[i + 2];
  }
  let packGrayBytes = false;
  if (bitDepth !== undefined && bitDepth < 8) {
    const samples = img.data16 ?? data;
    const step = (img.data16 ? 65535 : 255) / (2 ** bitDepth - 1);
    let compatible = isBw && !hasAlpha;
    // Native allows sub-byte quantization of 16-bit grayscale sources.
    // Automatic eight-bit output requires exact samples; forced grayscale
    // instead passes the original bytes through libpng-style packing.
    for (let i = 0; compatible && (img.bitsPerSample ?? (img.data16 ? 16 : 8)) <= 8 && i < samples.length; i += 4) compatible = samples[i]! % step === 0;
    packGrayBytes = !compatible && requestedColor === 0 && isBw && !hasAlpha;
    if (!compatible && !packGrayBytes) {
      options?.onPngBitDepthFallback?.();
      bitDepth = requestedColor === 4 ? 8 : undefined;
    }
  }
  if ((bitDepth === 8 || defaultCoder === "png24" && requestedColor !== 6) && img.data16) {
    data = Uint8Array.from(img.data16, value => Math.round(value / 257));
  }
  // Working precision must not promote a source with an eight-bit sample depth.
  let data16 = bitDepth === 16 ? (defaultCoder === "png24" && requestedColor !== 6 ? undefined : img.data16) ?? Uint16Array.from(data, value => value * 257) : bitDepth !== undefined && bitDepth <= 8 || (img.bitsPerSample ?? 16) <= 8 ? undefined : img.data16;
  const palette = (coder === "png8" || requestedColor === 3) ? new GifPalette(undefined, requestedColor === 3) : undefined;
  if (palette) {
    if (requestedColor === 3) palette.addSourceColors(img.data16 ?? data);
    for (let i = 0; i < data.length; i += 4) palette.add(data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!);
  }
  const pngPalette = palette?.finishPng(img.backgroundColor, requestedColor === 3);
  const minimumPaletteDepth = pngPalette ? pngPalette.bytes.length <= 6 ? 1 : pngPalette.bytes.length <= 12 ? 2 : pngPalette.bytes.length <= 48 ? 4 : 8 : 8;
  const requestedPaletteDepth = options?.pngBitDepth ?? defaultDepth;
  const paletteDepth = requestedColor === 3
    ? requestedPaletteDepth === undefined ? minimumPaletteDepth : Math.max(minimumPaletteDepth, Math.min(8, requestedPaletteDepth))
    : 8;
  if (requestedColor === 3 && requestedPaletteDepth !== undefined && requestedPaletteDepth < minimumPaletteDepth) options?.onPngBitDepthFallback?.();
  // Only reduce exact samples when HDRI values already fit the output range.
  if (bitDepth === undefined && data16?.every(value => value % 257 === 0)
      && !img.evaluateSamples?.some((value, index) => (index % 4 !== 3 || hasAlpha) && !(value >= 0 && value <= 255))) data16 = undefined;
  let grayKey: number | undefined;
  if (isBw && hasAlpha && !coder && requestedColor === undefined && options?.pngBitDepth === undefined && !options?.pngPreserveColormap && !excludePngChunk("tRNS", options?.pngExcludeChunks)) {
    const samples = data16 ?? data;
    const opaque = data16 ? 65535 : 255;
    const opaqueGrays = new Uint8Array((opaque + 1) / 8);
    let compatible = true;
    for (let i = 0; compatible && i < samples.length; i += 4) {
      const gray = samples[i]!;
      if (samples[i + 3] === opaque) {
        opaqueGrays[gray >>> 3]! |= 1 << (gray & 7);
        compatible = gray !== grayKey;
      } else if (samples[i + 3] === 0) {
        grayKey ??= gray;
        compatible = gray === grayKey && (opaqueGrays[gray >>> 3]! & (1 << (gray & 7))) === 0;
      } else compatible = false;
    }
    if (compatible && grayKey !== undefined) hasAlpha = false;
    else grayKey = undefined;
  }
  let exactPalette = options?.palette && !options.forceOpaque && !options.pngCoder && bitDepth === undefined && requestedColor === undefined && !isBw && !data16 ? new PngPalette() : undefined;
  if (options?.pngPreserveColormap && !options.forceOpaque && img.pngPalette && !coder && requestedColor === undefined && !bitDepth && !data16) exactPalette = new PngPalette(img.pngPalette);
  if (exactPalette && !exactPalette.add(data)) exactPalette = undefined;
  const colorType = exactPalette || palette ? 3 : isBw ? (hasAlpha ? 4 : 0) : (hasAlpha ? 6 : 2);
  const channels = isBw ? (hasAlpha ? [0, 3] : [0]) : (hasAlpha ? [0, 1, 2, 3] : [0, 1, 2]);
  // Grayscale PNG keeps the image's output depth after Q16 raster operations.
  if (colorType === 0 && grayKey === undefined && bitDepth === undefined && (img.depth === "uchar" || img.depth === "bit")) data16 = undefined;
  let grayDepth = bitDepth !== undefined && bitDepth < 8 && colorType === 0 ? bitDepth : 8;
  if (colorType === 0 && bitDepth === undefined && !data16) {
    grayDepth = 1;
    for (let i = 0; i < data.length && grayDepth < 8; i += 4) {
      while (data[i]! % (255 / (2 ** grayDepth - 1)) !== 0) grayDepth *= 2;
    }
  }
  const packedGray = colorType === 0 && grayDepth < 8;
  let transparency: Uint8Array | undefined;
  if ((grayKey !== undefined || requestedColor === 0 || requestedColor === 2 || coder === "png24" || coder === "png48") && !options?.forceOpaque && !excludePngChunk("tRNS", options?.pngExcludeChunks)) {
    const samples = data16 ?? data;
    const opaque = data16 ? 65535 : 255;
    // A rejected sub-byte grayscale request leaves the key in Q16 units.
    const keyScale = requestedColor === 0 && !isBw && options?.pngBitDepth !== undefined && options.pngBitDepth < 8 && !data16 ? 257 : 1;
    // ImageMagick selects the first fully transparent color, even on collisions.
    // Partial alpha alone supplies the default black key; RGB stays unchanged.
    for (let i = 0; i < samples.length; i += 4) {
      if (samples[i + 3]! === opaque) continue;
      transparency ??= new Uint8Array(colorType === 0 ? 2 : 6);
      if (samples[i + 3]! !== 0) continue;
      const key = new DataView(transparency.buffer);
      for (let channel = 0; channel < (colorType === 0 ? 1 : 3); channel++) key.setUint16(channel * 2, samples[i + channel]! * keyScale * (packedGray ? (2 ** grayDepth - 1) / 255 : 1));
      break;
    }
  }
  if (!data16 && transparency?.some((value, index) => index % 2 === 0 && value !== 0)) {
    options?.onPngWarning?.("tRNS chunk has out-of-range samples for bit_depth");
    options?.onPngWarning?.("Ignoring attempt to write 16-bit tRNS chunk when bit_depth is 8");
    transparency = undefined;
  }
  const bpp = palette ? 1 : channels.length * (data16 ? 2 : 1);
  const passes = pngPasses(width, height, !!options?.pngInterlace);
  const scanlineBytes = (w: number) => 1 + (exactPalette ? Math.ceil(w * exactPalette.depth / 8) : palette ? Math.ceil(w * paletteDepth / 8) : packedGray ? Math.ceil(w * grayDepth / 8) : w * bpp);
  let activeData = data;
  const totalScanlineBytes = passes.reduce((sum, pass) => sum + pass.height * scanlineBytes(pass.width), 0);
  if (
    !options?.pngInterlace && !data16 && options?.consumeInput &&
    bpp === 4 &&
    width >= 1 &&
    activeData.byteOffset === 0
  ) {
    if (activeData.buffer.byteLength >= totalScanlineBytes) {
      activeData = new Uint8Array(activeData.buffer, 0, totalScanlineBytes);
    } else if (
      activeData.byteLength === activeData.buffer.byteLength &&
      typeof (activeData.buffer as any).transfer === "function"
    ) {
      try {
        activeData = new Uint8Array((activeData.buffer as any).transfer(totalScanlineBytes));
      } catch {
        // Fall back to separate allocation if buffer transfer is unavailable.
      }
    }
  }
  const canFilterInPlace = Boolean(paletteDepth === 8 && !packedGray && !exactPalette && !options?.pngInterlace && !data16 && options?.consumeInput && width >= 1 && activeData.length >= totalScanlineBytes);
  const raw = canFilterInPlace ? activeData.subarray(0, totalScanlineBytes) : new Uint8Array(totalScanlineBytes);
  const rowScratch = canFilterInPlace ? new Uint8Array(width * 4) : undefined;
  const reverseRows = canFilterInPlace && bpp === 4;

  let passOffset = 0;
  for (const {x: x0, y: y0, dx, dy, width: passWidth, height: passHeight} of passes) {
    const rowSize = scanlineBytes(passWidth);
    for (let step = 0; step < passHeight; step++) {
      const row = reverseRows ? passHeight - 1 - step : step;
      const y = y0 + row * dy;
      const dstRow = passOffset + row * rowSize;
      let srcRowData = activeData;
      let rowBase = y * width * 4;
      if (rowScratch) {
        rowScratch.set(activeData.subarray(rowBase, rowBase + width * 4));
        srcRowData = rowScratch;
        rowBase = 0;
      }
      if (exactPalette) {
        const pixels = new Uint8Array(passWidth * 4);
        const indices = img.pngIndices ? new Uint8Array(passWidth) : undefined;
        for (let x = 0; x < passWidth; x++) {
          const source = y * width + x0 + x * dx;
          pixels.set(data.subarray(source * 4, source * 4 + 4), x * 4);
          if (indices) indices[x] = img.pngIndices![source]!;
        }
        raw.set(exactPalette.pack(pixels, indices), dstRow + 1);
        continue;
      }
      if (packedGray) {
        for (let x = 0; x < passWidth; x++) {
          const sample = srcRowData[rowBase + (x0 + x * dx) * 4]!;
          const value = packGrayBytes
            ? grayDepth === 1 ? Number(sample !== 0) : sample & (2 ** grayDepth - 1)
            : Math.round(sample * (2 ** grayDepth - 1) / 255);
          raw[dstRow + 1 + ((x * grayDepth) >> 3)]! |= value << (8 - grayDepth - x * grayDepth % 8);
        }
        continue;
      }
      if (palette && paletteDepth < 8) {
        for (let x = 0; x < passWidth; x++) {
          const src = rowBase + (x0 + x * dx) * 4;
          const value = pngPalette!.indices[palette.index(srcRowData[src]!, srcRowData[src + 1]!, srcRowData[src + 2]!, srcRowData[src + 3]!)]!;
          raw[dstRow + 1 + ((x * paletteDepth) >> 3)]! |= value << (8 - paletteDepth - x * paletteDepth % 8);
        }
        continue;
      }
      for (let x = 0; x < passWidth; x++) {
        const srcIdx = rowBase + (x0 + x * dx) * 4;
        const outCol = dstRow + 1 + x * bpp;
        if (palette) {
          raw[outCol] = pngPalette!.indices[palette.index(srcRowData[srcIdx]!, srcRowData[srcIdx + 1]!, srcRowData[srcIdx + 2]!, srcRowData[srcIdx + 3]!)]!;
        } else {
          for (let channel = 0; channel < channels.length; channel++) {
            const value = (data16 ?? srcRowData)[srcIdx + channels[channel]!]!;
            if (data16) {
              raw[outCol + channel * 2] = value >>> 8;
              raw[outCol + channel * 2 + 1] = value & 255;
            } else raw[outCol + channel] = value;
          }
        }
      }
    }
    const prediction = options?.pngPrediction ?? (exactPalette || packedGray || paletteDepth < 8 ? 0 : 1);
    // Work backwards so predictors can read unfiltered bytes without row copies.
    for (let row = passHeight - 1; row >= 0; row--) {
      const offset = passOffset + row * rowSize;
      const scanline = raw.subarray(offset + 1, offset + rowSize);
      const previous = raw.subarray(row > 0 ? offset - rowSize + 1 : offset, offset);
      const pixelBytes = exactPalette || packedGray || palette ? 1 : bpp;
      const filter = row === 0 && prediction > 0 && options?.pngPrediction !== undefined ? 1 : prediction;
      raw[offset] = filterPngRow(scanline, previous, pixelBytes, filter);
    }
    passOffset += passHeight * rowSize;
  }
  if (options?.consumeInput && !canFilterInPlace && data.byteOffset === 0 && typeof (data.buffer as any).transfer === "function") {
    try { (data.buffer as any).transfer(0); } catch { /* Buffer detachment is best-effort; ordinary garbage collection remains available. */ }
  }

  const level = Math.max(0, Math.min(9, options?.compressionLevel ?? 6)) as
    | 0
    | 1
    | 2
    | 3
    | 4
    | 5
    | 6
    | 7
    | 8
    | 9;
  const compressed = transformBytes(raw, { direction: "encode", format: "zlib", level });
  if (typeof (raw.buffer as any).transfer === "function" && (options?.consumeInput || (raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength))) {
    try { (raw.buffer as any).transfer(0); } catch { /* Buffer detachment is best-effort; ordinary garbage collection remains available. */ }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = exactPalette?.depth ?? (palette ? paletteDepth : packedGray ? grayDepth : data16 ? 16 : 8);
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = options?.pngInterlace ? 1 : 0;

  const phys = new Uint8Array(9);
  const physView = new DataView(phys.buffer);
  // setUint32 truncates fractional pixels per meter, matching ImageMagick.
  const ppu = density / 0.0254;
  physView.setUint32(0, resolution ? resolution.x * scale : ppu, false);
  // ImageMagick adds 0.5 before dividing the vertical inch resolution by 2.54.
  physView.setUint32(4, resolution && resolution.unit !== "inch" ? resolution.y * scale : (100 * (resolution?.y ?? density) + 0.5) / 2.54, false);
  phys[8] = resolution?.unit === "unknown" ? 0 : 1; // meter

  const orientation = options?.orientation ?? img.orientation;
  const exifChunk = img.exif || (options?.synthesizeExif !== false && orientation !== undefined)
    ? [makeChunk("eXIf", buildExifApp1Segment({ synthesizeExif: options?.synthesizeExif, exif: img.exif, width: img.width, height: img.height, orientation, density, resolution }).subarray(6))]
    : [];
  const background = img.backgroundColor === undefined ? undefined : backgroundChunk(img.backgroundColor, ihdr[8]!, colorType, exactPalette?.bytes ?? pngPalette?.bytes);
  const xmp = img.xmp ? xmpChunk(img.xmp, orientation) : undefined;
  const chunks = [
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    ...(transparency ? [makeChunk("tRNS", transparency)] : []),
    ...(img.gamma === undefined ? [] : [gammaChunk(img.gamma)]),
    ...(img.chromaticity === undefined ? [] : [chromaticityChunk(img.chromaticity)]),
    ...(img.icc && !excludePngChunk("iCCP", options?.pngExcludeChunks) && pngIccCompatible(img.icc, colorType, options?.onPngWarning) ? [iccChunk(img.icc)] : []),
    ...(exactPalette ? [makeChunk("PLTE", exactPalette.bytes), ...(exactPalette.transparency ? [makeChunk("tRNS", exactPalette.transparency)] : [])] : []),
    ...(palette ? [makeChunk("PLTE", pngPalette!.bytes), ...(pngPalette!.transparency ? [makeChunk("tRNS", pngPalette!.transparency)] : [])] : []),
    ...(!options?.omitPngResolution && (resolution !== undefined || options?.density !== undefined) ? [makeChunk("pHYs", phys)] : []),
    ...(background ? [background] : []),
    ...exifChunk,
    ...(orientation !== undefined ? [makeChunk("orNT", Uint8Array.of(orientation))] : []),
    ...textChunks(img.properties),
    ...rawProfileChunks({ ...img, density, resolution }),
    ...(xmp ? [xmp] : []),
    ...(img.virtualCanvas === undefined || img.virtualCanvas.width === width && img.virtualCanvas.height === height && img.virtualCanvas.x === 0 && img.virtualCanvas.y === 0 ? [] : [canvasChunk(img.virtualCanvas)]),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", new Uint8Array(0))
  ];

  const retainedChunks = chunks.filter((chunk, index) => index === 0 || (chunk[4]! & 32) === 0 || chunk === xmp && options?.pngKeepXmp || !excludePngChunk(String.fromCharCode(...chunk.subarray(4, 8)), options?.pngExcludeChunks));
  return joinPngChunks(retainedChunks);
}

/** Encode MSB-first, byte-aligned bitmap rows with two RGBA palette entries. */
export function encodeBitmapPng(width: number, height: number, bitmap: Uint8Array, foreground: readonly number[],
  background: readonly number[], pixelsPerMeter: number): Uint8Array {
  const stride = Math.ceil(width / 8);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 0x7fffffff || height > 0x7fffffff || bitmap.length !== stride * height ||
      foreground.length !== 4 || background.length !== 4) throw new Error("Invalid PNG bitmap");
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(bitmap.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const ihdr = new Uint8Array(13);
  const header = new DataView(ihdr.buffer);
  header.setUint32(0, width);
  header.setUint32(4, height);
  ihdr[8] = 1;
  ihdr[9] = 3;
  const phys = new Uint8Array(9);
  const resolution = new DataView(phys.buffer);
  resolution.setUint32(0, pixelsPerMeter);
  resolution.setUint32(4, pixelsPerMeter);
  phys[8] = 1;
  return joinPngChunks([
    PNG_SIGNATURE, makeChunk("IHDR", ihdr),
    makeChunk("PLTE", Uint8Array.of(foreground[0]!, foreground[1]!, foreground[2]!, background[0]!, background[1]!, background[2]!)),
    makeChunk("tRNS", Uint8Array.of(foreground[3]!, background[3]!)),
    makeChunk("pHYs", phys),
    makeChunk("IDAT", transformBytes(raw, { direction: "encode", format: "zlib", level: 6 })),
    makeChunk("IEND", new Uint8Array(0))
  ]);
}

function joinPngChunks(chunks: Uint8Array[]): Uint8Array {
  const totalLength = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(totalLength);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export function decodePngToCanvas(
  bytes: Uint8Array,
  canvas: RgbaImage,
  dstX: number,
  dstY: number
): { readonly width: number; readonly height: number; readonly anyTransparent: boolean } | undefined {
  if (!isPngBytes(bytes) || bytes.length < 24) return undefined;
  const meta = readPngMetadata(bytes);
  const width = meta.width;
  const height = meta.height;
  if (meta.isProgressive || width <= 0 || height <= 0) return undefined;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let bitDepth = 8;
  let colorType = 6;
  const idatChunks: Uint8Array[] = [];

  let pos = 8;
  while (pos + 8 <= bytes.length) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!);
    const dataStart = pos + 8;
    if (dataStart + len + 4 > bytes.length) throw new Error("Truncated PNG chunk");
    if (pngCrc32(bytes.subarray(pos + 4, dataStart + len)) !== view.getUint32(dataStart + len, false)) {
      if ((bytes[pos + 4]! & 32) === 0) throw new Error(`PNG ${type} CRC mismatch`);
      pos = dataStart + len + 4;
      continue;
    }
    if ((bytes[pos + 4]! & 32) === 0 && type !== "IHDR" && type !== "PLTE" && type !== "IDAT" && type !== "IEND") {
      throw new Error(`PNG unhandled critical chunk ${type}`);
    }
    const chunk = bytes.subarray(dataStart, dataStart + len);
    if (type === "IHDR" && len >= 13) {
      bitDepth = chunk[8]!;
      colorType = chunk[9]!;
    } else if (type === "IDAT") {
      idatChunks.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    pos = dataStart + len + 4;
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || (colorType === 2 && meta.hasAlpha) || idatChunks.length === 0) {
    return undefined;
  }

  const bpp = colorType === 6 ? 4 : 3;
  const rowPixelBytes = width * bpp;
  const rowStride = 1 + rowPixelBytes;
  const prevRow = new Uint8Array(rowPixelBytes);
  const curRow = new Uint8Array(rowStride);
  let y = 0;
  let rowFill = 0;
  let anyTransparent = false;

  const inf = createByteCodec({ direction: "decode", format: "zlib-or-gzip" });
  const onData = (chunk: Uint8Array) => {
    let cOff = 0;
    while (cOff < chunk.length && y < height) {
      const need = rowStride - rowFill;
      const take = Math.min(need, chunk.length - cOff);
      curRow.set(chunk.subarray(cOff, cOff + take), rowFill);
      rowFill += take;
      cOff += take;
      if (rowFill === rowStride) {
        const filterType = curRow[0]!;
        if (filterType > 4) throw new Error(`Invalid PNG row filter: ${filterType}`);
        const decoder = new RustPngRowDecoder(bpp, filterType);
        try { decoder.push(curRow.subarray(1), prevRow); }
        finally { decoder.close(); }
        prevRow.set(curRow.subarray(1));
        const cy = dstY + y;
        if (cy >= 0 && cy < canvas.height) {
          const xStart = Math.max(0, -dstX);
          const xEnd = Math.min(width, canvas.width - dstX);
          let dstIdx = (cy * canvas.width + (dstX + xStart)) * 4;
          let srcIdx = 1 + xStart * bpp;
          for (let x = xStart; x < xEnd; x++) {
            const r = curRow[srcIdx]!;
            const g = curRow[srcIdx + 1]!;
            const b = curRow[srcIdx + 2]!;
            const a = bpp === 4 ? curRow[srcIdx + 3]! : 255;
            if (a < 255) anyTransparent = true;
            if (a === 255) {
              canvas.data[dstIdx] = r;
              canvas.data[dstIdx + 1] = g;
              canvas.data[dstIdx + 2] = b;
              canvas.data[dstIdx + 3] = 255;
            } else if (a > 0) {
              const sa = a / 255;
              const da = (canvas.data[dstIdx + 3] ?? 0) / 255;
              const outA = sa + da * (1 - sa);
              if (outA > 0) {
                canvas.data[dstIdx] = Math.round((r * sa + (canvas.data[dstIdx] ?? 0) * da * (1 - sa)) / outA);
                canvas.data[dstIdx + 1] = Math.round((g * sa + (canvas.data[dstIdx + 1] ?? 0) * da * (1 - sa)) / outA);
                canvas.data[dstIdx + 2] = Math.round((b * sa + (canvas.data[dstIdx + 2] ?? 0) * da * (1 - sa)) / outA);
                canvas.data[dstIdx + 3] = Math.round(outA * 255);
              }
            } else if (canvas.data[dstIdx + 3] === 0) {
              canvas.data.fill(0, dstIdx, dstIdx + 3);
            }
            srcIdx += bpp;
            dstIdx += 4;
          }
        }
        y++;
        rowFill = 0;
      }
    }
    if (typeof (chunk.buffer as unknown as { transfer?: (n: number) => ArrayBuffer }).transfer === "function") {
      try { (chunk.buffer as unknown as { transfer: (n: number) => ArrayBuffer }).transfer(0); } catch { /* Detachment is best effort for host buffers. */ }
    }
  };
  try {
    for (let i = 0; i < idatChunks.length; i++) {
      for (const chunk of inf.push(idatChunks[i]!, i === idatChunks.length - 1)) onData(chunk);
      if (inf.complete) break;
    }
  } catch (error) {
    if (error instanceof ByteCodecError) return undefined;
    throw error;
  } finally { inf.close(); }
  if (y < height) return undefined;
  return { width, height, anyTransparent };
}
