import {retainSoftEdgePicture} from "./odt-picture-soft-edge.js";
import { invertPicturePixels } from "./odt-picture-inversion.js";
import { encodeJpegFromStorage, decodePngToStorage, decodeJpegToStorage, decodeBmpToStorage, decodeGifToStorage, decodeTiffToStorage } from "@poe-code/image-ast";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import { resamplePdfImage } from "./retained-image-resample.js";
import { gammaPicturePixels, grayscalePicturePixels, watermarkPicturePixels, monochromePicturePixels, bluePicturePixels } from "./odt-image.js";
import type { RetainedImage } from "./retained-blocks.js";
import {duotonePicturePixels} from "./docx-image-duotone.js";
import {replacePictureColors} from "./docx-image-color-replacement.js";
import {docxPictureTone} from "./docx-picture-tone.js";

/** Tint the source silhouette in bounded chunks, retaining alpha and RGB off heap. */
export async function retainPdfImageShadow(storage: PagedStorage, image: NonNullable<Awaited<ReturnType<typeof retainPdfImage>>>, color: number, opacity: number, signal: AbortSignal) {
  if (image.chart) throw new Error("Unsupported chart picture shadow");
  const width = image.alpha ? image.width : 1, height = image.alpha ? image.height : 1;
  const count = width * height, alpha = storage.allocate(count);
  let offset = 0, position = 0, size = 0;
  const reader = new ReadableStream<BufferSource>({async pull(controller) {
    signal.throwIfAborted();
    if (offset === count) { controller.close(); return; }
    const pixels = Math.min(4096, count - offset), bytes = new Uint8Array(pixels * 3);
    const mask = image.alpha ? await storage.read(image.alpha + offset, pixels) : new Uint8Array(pixels).fill(255);
    for (let i = 0; i < pixels; i++) {
      bytes[i * 3] = color >> 16 & 255; bytes[i * 3 + 1] = color >> 8 & 255; bytes[i * 3 + 2] = color & 255;
      mask[i] = Math.round(mask[i]! * opacity / 100);
    }
    await storage.write(alpha + offset, mask);
    offset += pixels; controller.enqueue(bytes);
    await yieldTurn(signal);
  }}).pipeThrough(new CompressionStream("deflate")).getReader();
  try {
    for (;;) {
      const item = await reader.read(); if (item.done) break;
      const at = await storage.append(item.value); if (!size) position = at;
      size += item.value.length; await yieldTurn(signal);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  return {width, height, components: 3, jpeg: false, position, size, alpha};
}

/** Image samples and encoded payloads remain in the document's caller backing. */
export async function retainPdfImage(storage: PagedStorage, image: RetainedImage, signal: AbortSignal, lossless = true, quality = 90, maxResolution = 0) {
  if (image.chart) return {chart: image.chart, position: image.position, size: image.size, width: image.width, height: image.height};
  const tone = docxPictureTone(image.brightness, image.contrast);
  const dimensions = (width: number, height: number) => {
    // LibreOffice preserves small source images even above the requested DPI.
    if (width <= 50 || height <= 50) return {width, height};
    // A crop enlarges the full source behind its clipping rectangle.
    const placedWidth = Math.abs(image.width) * 100000 / (100000 - (image.crop?.[0] ?? 0) - (image.crop?.[2] ?? 0));
    const placedHeight = Math.abs(image.height) * 100000 / (100000 - (image.crop?.[1] ?? 0) - (image.crop?.[3] ?? 0));
    // The 96-DPI export device maps the full display size to pixels and back
    // before applying the requested DPI (PDFWriterImpl::implWriteBitmapEx).
    const targetWidth = Math.round(placedWidth * 96 / 72) * maxResolution / 96;
    const targetHeight = Math.round(placedHeight * 96 / 72) * maxResolution / 96;
    // The four-pixel tolerance controls whether to resize, not the final dimensions.
    if (width <= targetWidth + 4 && height <= targetHeight + 4) return {width, height};
    const scale = maxResolution > 50 && placedWidth > 0 && placedHeight > 0
      ? Math.min(1, targetWidth / width, targetHeight / height) : 1;
    return {width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale))};
  };
  let decoded: Awaited<ReturnType<typeof decodePngToStorage>>;
  const source = {size: image.size, read: (position: number, length: number) => storage.read(image.position + position, length)};
  const signature = await source.read(0, Math.min(8, image.size));
  // Destination alpha is only qualified for PNG; JPEG keeps its RGB-only path.
  const colorReplacement = signature[0] === 137 || image.colorReplacement?.[2] === undefined ? image.colorReplacement : undefined;
  const gif = signature[0] === 71 && signature[1] === 73 && signature[2] === 70 && signature[3] === 56 && (signature[4] === 55 || signature[4] === 57) && signature[5] === 97;
  const bmp = signature[0] === 66 && signature[1] === 77;
  const tiff = signature[0] === 73 && signature[1] === 73 && signature[2] === 42 && signature[3] === 0
    || signature[0] === 77 && signature[1] === 77 && signature[2] === 0 && signature[3] === 42;
  if (bmp) {
    if (image.size < 54) return undefined;
    const bytes = await source.read(0, 54), header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Ordinary BITMAPINFOHEADER, 24-bit BI_RGB only; retain the existing
    // bounded decoder without admitting palettes, alpha, profiles or compression.
    if (header.getUint32(14, true) !== 40 || header.getUint16(28, true) !== 24 || header.getUint32(30, true) !== 0) return undefined;
  }
  if (gif || bmp || tiff || image.size > 8 && signature[0] === 137 && signature[1] === 80 && signature[2] === 78 && signature[3] === 71) {
    let failed = false, failure: unknown;
    const guarded = async <T>(operation: () => Promise<T>): Promise<T> => { try { return await operation(); } catch (error) { failed = true; failure = error; throw error; } };
    try {
      decoded = await (gif ? decodeGifToStorage : bmp ? decodeBmpToStorage : tiff ? decodeTiffToStorage : decodePngToStorage)({size: source.size, read: (position, length) => guarded(() => source.read(position, length))}, {
        allocate: length => { try { return storage.allocate(length); } catch (error) { failed = true; failure = error; throw error; } },
        read: (position, length) => guarded(() => storage.read(position, length)),
        write: (position, bytes) => guarded(() => storage.write(position, bytes))
      }, signal, {unlimited: true});
    } catch { signal.throwIfAborted(); if (failed) throw failure; return undefined; }
  } else if (image.size > 3 && signature[0] === 255 && signature[1] === 216) {
    let width = 1, height = 1, components = 3, position = 2, work = 0;
    const byte = async (offset: number) => (await source.read(offset, 1))[0]!;
    while (position + 1 < image.size) {
      signal.throwIfAborted(); if (++work % 4096 === 0) await yieldTurn(signal);
      if (await byte(position) !== 255) { position++; continue; }
      while (position < image.size && await byte(position) === 255) { position++; if (++work % 4096 === 0) await yieldTurn(signal); }
      if (position >= image.size) break;
      const marker = await byte(position++);
      if (marker === 217 || marker === 218) break;
      if (marker === 216 || marker >= 208 && marker <= 215 || marker === 1) continue;
      if (position + 1 >= image.size) break;
      const length = (await byte(position) * 256 + await byte(position + 1)) - 2; position += 2;
      if (length < 0 || position + length > image.size) break;
      if ((marker === 192 || marker === 193 || marker === 194) && length >= 6) {
        const frame = await source.read(position, 6);
        height = Math.max(1, frame[1]! * 256 + frame[2]!); width = Math.max(1, frame[3]! * 256 + frame[4]!); components = frame[5]!; break;
      }
      position += length;
    }
    const reduced = dimensions(width, height);
    // LibreOffice PDFExtOutDevData::HasAdequateCompression compares the native
    // stream against quality bands, using a strict integer compression ratio.
    const targetRatio = quality > 95 ? 400 : quality > 90 ? 700 : quality > 85 ? 1000
      : quality > 80 ? 1200 : quality > 75 ? 1500 : undefined;
    const adequate = targetRatio !== undefined && components !== 4 && (width >= 32 || height >= 32)
      && maxResolution === 0 && !image.crop?.some(value => value !== 0)
      && Math.floor(400 * width * height / image.size) > targetRatio;
    if (!colorReplacement && !image.duotone && !tone && !image.softEdgeRadius && !image.colorInversion && (image.gamma ?? 1) === 1 && !image.blue && image.colorMode === undefined && image.monochromeThreshold === undefined && components !== 4 && (lossless || adequate) && reduced.width === width && reduced.height === height) return {width, height, components, jpeg: true, position: image.position, size: image.size, alpha: 0};
    decoded = await decodeJpegToStorage(source, storage, signal);
    // The decoder resolves CMYK inks to RGBA; encode those RGB samples, not CMYK.
    if (decoded.space === "cmyk") decoded = {...decoded, space: "srgb", channels: 3};
  } else return undefined;
  if ((signature[0] === 137 || signature[0] === 255) && colorReplacement) {
    for (let first = 0; first < decoded.width * decoded.height; first += 4096) {
      signal.throwIfAborted();
      const bytes = await storage.read(decoded.position + first * 4, Math.min(4096, decoded.width * decoded.height - first) * 4);
      replacePictureColors(bytes, colorReplacement, signature[0] === 255 ? "jpeg" : "png", decoded.hasAlpha);
      await storage.write(decoded.position + first * 4, bytes);
      await yieldTurn(signal);
    }
  }
  if (image.duotone) decoded = {...decoded, space: "srgb", channels: decoded.hasAlpha ? 4 : 3};
  if (image.softEdgeRadius) decoded = await retainSoftEdgePicture(decoded, storage, image, image.softEdgeRadius, signal);
  const reduced = dimensions(decoded.width, decoded.height);
  if (reduced.width !== decoded.width || reduced.height !== decoded.height) decoded = await resamplePdfImage(decoded, storage, reduced, signal);
  let jpeg = !lossless && decoded.width >= 32 && decoded.height >= 32;
  const count = decoded.width * decoded.height, rgb = storage.allocate(count * 3), alpha = storage.allocate(count);
  let transparent = false;
  for (let first = 0; first < count; first += 4096) {
    signal.throwIfAborted();
    const length = Math.min(4096, count - first), bytes = await storage.read(decoded.position + first * 4, length * 4);
    if (image.duotone) duotonePicturePixels(bytes, image.duotone);
    if (image.colorMode === "greyscale") grayscalePicturePixels(bytes);
    if (image.colorMode === "watermark") watermarkPicturePixels(bytes);
    if (image.colorMode === "mono" || image.monochromeThreshold !== undefined) {
      // DrawingML uses native mono mode at 50%; other values are truncated
      // to an 8-bit threshold by LibreOffice before BitmapMonochromeFilter.
      const threshold = image.monochromeThreshold === undefined || image.monochromeThreshold === 50000
        ? 128 : Math.trunc(image.monochromeThreshold * 255 / 100000);
      monochromePicturePixels(bytes, threshold);
    }
    if (tone) for (let pixel = 0; pixel < bytes.length; pixel += 4)
      for (let channel = 0; channel < 3; channel++)
        bytes[pixel + channel] = tone[bytes[pixel + channel]!]!;
    if (image.blue) bluePicturePixels(bytes, image.blue);
    if (image.gamma !== undefined && image.gamma !== 1) gammaPicturePixels(bytes, image.gamma);
    if (image.colorInversion) invertPicturePixels(bytes);
    const colors = new Uint8Array(length * 3), mask = new Uint8Array(length);
    for (let pixel = 0; pixel < length; pixel++) {
      colors.set(bytes.subarray(pixel * 4, pixel * 4 + 3), pixel * 3); mask[pixel] = bytes[pixel * 4 + 3]!;
      transparent ||= mask[pixel]! < 255;
      // JPEG composites RGBA onto white; its color input must exclude the saved alpha.
      if (jpeg) bytes[pixel * 4 + 3] = 255;
    }
    if (jpeg) await storage.write(decoded.position + first * 4, bytes);
    await storage.write(rgb + first * 3, colors); await storage.write(alpha + first, mask); await yieldTurn(signal);
  }
  async function* compressedRgb(bitmap?: "color" | "alpha") {
    let offset = 0;
    let palette = bitmap === "alpha";
    const stream = new ReadableStream<BufferSource>({
      async pull(controller) {
        try {
          signal.throwIfAborted();
          if (palette) {
            palette = false;
            const bytes = new Uint8Array(1024);
            for (let i = 0; i < 256; i++) bytes.fill(i, i * 4, i * 4 + 3);
            controller.enqueue(bytes); return;
          }
          if (bitmap) {
            if (offset === count) { controller.close(); return; }
            const x = offset % decoded.width, y = decoded.height - 1 - Math.floor(offset / decoded.width);
            const length = Math.min(4096, decoded.width - x), channels = bitmap === "color" ? 3 : 1;
            const padding = x + length === decoded.width ? (4 - decoded.width * channels % 4) % 4 : 0;
            const bytes = new Uint8Array(length * channels + padding);
            bytes.set(await storage.read((bitmap === "color" ? rgb : alpha) + (y * decoded.width + x) * channels, length * channels));
            for (let i = 0; i < length * channels; i += channels) {
              if (bitmap === "color") [bytes[i], bytes[i + 2]] = [bytes[i + 2]!, bytes[i]!];
              else bytes[i] = 255 - bytes[i]!;
            }
            offset += length; await yieldTurn(signal); controller.enqueue(bytes); return;
          }
          if (offset === count * 3) { controller.close(); return; }
          const bytes = await storage.read(rgb + offset, Math.min(16384, count * 3 - offset));
          offset += bytes.length; controller.enqueue(new Uint8Array(bytes));
        } catch (error) { controller.error(error); }
      }
    }).pipeThrough(new CompressionStream("deflate"));
    const reader = stream.getReader();
    try { for (;;) { const item = await reader.read(); if (item.done) return; yield item.value; } }
    finally { await reader.cancel(); reader.releaseLock(); }
  }
  // Only bounded codec chunks enter host memory; the payload stays in caller storage.
  let position = 0, size = 0;
  for await (const bytes of jpeg ? encodeJpegFromStorage(decoded, storage, signal, {quality, chromaSubsampling: "4:2:0"}) : compressedRgb()) {
    signal.throwIfAborted();
    const start = await storage.append(bytes);
    position ||= start; size += bytes.length;
    await yieldTurn(signal);
  }
  if (jpeg && (bmp || tiff || signature[0] === 137)) {
    // PDFWriterImpl compares newly encoded JPEGs with a compressed DIB, not
    // with the final PDF Flate stream. Estimate that bitmap in bounded chunks:
    // bottom-up BGR rows, four-byte padding, and file/info/compression headers
    // (14 + 40 + 12), followed by BitmapEx's nine-byte transparency marker.
    // Alpha uses a separate paletted DIB. CompressionStream and its uncompressed
    // alpha rows are an estimate, not byte-identical to LO's level-3/RLE codec.
    let bitmapSize = 14 + 40 + 12 + 9;
    for (const bitmap of transparent ? ["color", "alpha"] as const : ["color"] as const) {
      if (bitmap === "alpha") bitmapSize += 14 + 40 + 12;
      for await (const bytes of compressedRgb(bitmap)) {
        bitmapSize += bytes.length;
        await yieldTurn(signal);
        if (bitmapSize >= size) break;
      }
      if (bitmapSize >= size) break;
    }
    if (size > bitmapSize) {
      jpeg = false; position = 0; size = 0;
      for await (const bytes of compressedRgb()) {
        signal.throwIfAborted();
        const start = await storage.append(bytes);
        position ||= start; size += bytes.length;
        await yieldTurn(signal);
      }
    }
  }
  // JPEG retains the decoded color space; the Flate payload always contains RGB.
  const components = jpeg ? decoded.space === "b-w" || decoded.space === "grey16" ? 1 : decoded.space === "cmyk" ? 4 : 3 : 3;
  return {width: decoded.width, height: decoded.height, components, jpeg, position, size, alpha: transparent ? alpha : 0};
}
