import type { PdfRetainedPage } from "../retained-document.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfRetainedPageEvaluationOptions } from "../content/retained-page.js";
import { readBytes } from "@poe-code/safe-fs/contracts";
import { resolveFusePath, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { PdfStagingStorage } from "../staging-budget.js";
import { PdfError } from "../errors.js";
import { StoredOperationsWriter } from "../content/stored-operations.js";
import { getBitmapCropRect, getDisplayListCropBox, renderOperationStreamWindow, type RenderToPngOptions, type RetainedImageSamplerCache } from "./raster.js";

export interface PdfRetainedPixelOptions extends Omit<RenderToPngOptions, "hideAnnotations">, PdfRetainedPageEvaluationOptions {
  readonly tileSize?: number;
  /** Driver scratch only; rasterizer window surfaces, evaluator resources and nested paint state are additional. */
  readonly maxPixelWorkingBytes?: number;
}
export interface PdfRetainedPixels {
  readonly width: number;
  readonly height: number;
  /** Row-major RGBA. Each yielded chunk is owned by the consumer. */
  readonly pixels: AsyncIterable<Uint8Array>;
}

/** Render one bounded window at a time into caller-backed row storage, then
 * stream transformed pixels without allocating the full page or collecting paints.
 * With caller-owned image backing, evaluate once and replay stored paints per
 * tile. Otherwise replay evaluation. Nested captures/resources retain their own
 * admission contracts. Pixel storage is acquired lazily and owned by the iterator. */
export async function renderRetainedPagePixels(page: PdfRetainedPage, storage: PdfIndexStorage,
  options: PdfRetainedPixelOptions = {}): Promise<PdfRetainedPixels> {
  const { signal } = options; signal?.throwIfAborted();
  const tileSize = options.tileSize ?? 128, chunkBytes = options.chunkBytes ?? 65536;
  const maximum = options.maxPixelWorkingBytes ?? Infinity;
  if (!Number.isSafeInteger(tileSize) || tileSize < 1 || !Number.isSafeInteger(chunkBytes) || chunkBytes < 4
    || (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0))) throw new RangeError("Invalid retained pixel limits");
  const scratch = tileSize * tileSize * 4 + chunkBytes * 6;
  if (!Number.isSafeInteger(scratch) || scratch > maximum) throw new PdfError("E_LIMIT", "PDF pixel driver working byte limit exceeded");
  const attributes = await page.attributes(); signal?.throwIfAborted();
  const [x0, y0, x1, y1] = attributes.mediaBox;
  const geometry = { width: Math.abs(x1 - x0), height: Math.abs(y1 - y0), origin: [Math.min(x0, x1), Math.min(y0, y1)] as const };
  const userUnit = attributes.userUnit ?? 1;
  const baseScale = options.scale ?? (options.dpi ? options.dpi / 72 : 1.5);
  const scaleX = (options.dpiX !== undefined ? options.dpiX / 72 : baseScale) * userUnit, scaleY = (options.dpiY !== undefined ? options.dpiY / 72 : baseScale) * userUnit;
  const resolutionX = options.dpiX ?? (options.scale === undefined ? options.dpi : undefined);
  const dpiX = resolutionX === undefined ? undefined : resolutionX * userUnit;
  const resolutionY = options.dpiY ?? (options.scale === undefined ? options.dpi : undefined);
  const dpiY = resolutionY === undefined ? undefined : resolutionY * userUnit;
  const rounding = options.dpiX !== undefined || options.dpiY !== undefined || options.dpi !== undefined ? Math.ceil : Math.round;
  // Multiply by DPI before dividing: 792 * (150 / 72) exceeds 1650 by one ULP.
  const extent = (points: number, scale: number, dpi?: number) => rounding(dpi === undefined ? points * scale : points * dpi / 72);
  const width = Math.max(1, extent(geometry.width, scaleX, dpiX)), height = Math.max(1, extent(geometry.height, scaleX, dpiX));
  const resample = Math.abs(scaleX - scaleY) > 1e-6;
  const targetHeight = resample ? Math.max(1, extent(geometry.height, scaleY, dpiY)) : height;
  if (![scaleX, scaleY].every(value => Number.isFinite(value) && value > 0)
    || ![width, height, targetHeight, width * height * 4, width * targetHeight * 4].every(Number.isSafeInteger)) throw new RangeError("Invalid retained raster dimensions");
  let crop = { x: 0, y: 0, width, height: targetHeight };
  if (options.useCropBox) {
    const box = getDisplayListCropBox({ ...geometry, cropBox: [attributes.cropBox[0] - geometry.origin[0], attributes.cropBox[1] - geometry.origin[1], attributes.cropBox[2] - geometry.origin[0], attributes.cropBox[3] - geometry.origin[1]] });
    crop = getBitmapCropRect(width, targetHeight, { x: box[0] * scaleX, y: (geometry.height - box[3]) * scaleY, width: extent(box[2] - box[0], scaleX, dpiX), height: extent(box[3] - box[1], scaleY, dpiY) });
  }
  const rotation = attributes.rotation, quarter = rotation === 90 || rotation === 270;
  const rotated = { width: quarter ? crop.height : crop.width, height: quarter ? crop.width : crop.height };
  const output = options.cropRect ? getBitmapCropRect(rotated.width, rotated.height, options.cropRect) : { x: 0, y: 0, ...rotated };
  const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
  async function* pixels(): AsyncGenerator<Uint8Array, void, void> {
    const owned = scopeFuseFileSystem(shared.fs, () => {}, signal ?? new AbortController().signal);
    const io = signal ? { signal } : {};
    let failed = false;
    async function* bands() {
      let work = 0;
      const samplerCache: RetainedImageSamplerCache = {};
      const paints = options.imageStorage ? new StoredOperationsWriter(options.imageStorage, signal) : undefined;
      if (paints) for await (const event of page.evaluateSteps(shared, { ...options, chunkBytes, ...(options.splashImageSampling ? { imageRasterScale: scaleX } : {}) })) {
        const operation = event.operation;
        if (!event.captured && !(options.hideText && (operation.kind === "glyph" || operation.textSource))) await paints.append(operation);
        if (++work % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
      }
      const stored = paints?.snapshot();
      const sampleX = (x: number) => resample ? Math.min(width - 1, Math.floor(((crop.x + x) / width) * width)) : crop.x + x;
      const sampleY = (y: number) => resample ? Math.min(height - 1, Math.floor(((crop.y + y) / targetHeight) * height)) : crop.y + y;
      const sourceX = (x: number, y: number) => sampleX(rotation === 90 ? y : rotation === 180 ? crop.width - 1 - x : rotation === 270 ? crop.width - 1 - y : x);
      const sourceY = (x: number, y: number) => sampleY(rotation === 90 ? crop.height - 1 - x : rotation === 180 ? crop.height - 1 - y : rotation === 270 ? x : y);
      // Find the output interval sampling a source window, using the same
      // rounding as pixel sampling, including fractional DPI edges.
      const boundary = (end: number, at: number, sample: (value: number) => number) => {
        let start = 0;
        while (start < end) {
          const middle = start + Math.floor((end - start) / 2);
          if (sample(middle) < at) start = middle + 1;
          else end = middle;
        }
        return start;
      };
      const chunk = new Uint8Array(chunkBytes - chunkBytes % 4);
      // Split large-tile scratch between the band and its rendered window so
      // small I/O chunks do not force repeated evaluation of expensive paints.
      const bandBytes = Math.min(output.width * output.height * 4, Math.floor(tileSize * tileSize / 2) * 4);
      const buffer = bandBytes <= chunk.length ? chunk : new Uint8Array(bandBytes);
      const windowPixels = Math.min(tileSize * tileSize, buffer.length / 4);
      const bandWidth = Math.min(output.width, buffer.length / 4);
      const bandHeight = Math.max(1, Math.floor(buffer.length / (output.width * 4)));
      // Full-width bands coalesce adjacent windows. Rows wider than the buffer
      // are split horizontally; neither path allocates page-sized scratch.
      for (let by = output.y; by < output.y + output.height; by += bandHeight) {
        const bh = Math.min(bandHeight, output.y + output.height - by);
        for (let bx = output.x; bx < output.x + output.width; bx += bandWidth) {
          const bw = Math.min(bandWidth, output.x + output.width - bx);
          const ax = sourceX(bx, by), ay = sourceY(bx, by);
          const zx = sourceX(bx + bw - 1, by + bh - 1), zy = sourceY(bx + bw - 1, by + bh - 1);
          const endX = Math.max(ax, zx) + 1, endY = Math.max(ay, zy) + 1;
          // Reshape windows to fill a thin band without increasing their pixel
          // area. This avoids multiplying paint replays as page width grows.
          const windowWidth = Math.min(endX - Math.min(ax, zx), Math.floor(windowPixels / Math.min(tileSize, windowPixels, endY - Math.min(ay, zy))));
          const windowHeight = Math.min(endY - Math.min(ay, zy), Math.floor(windowPixels / windowWidth));
          for (let ty = Math.min(ay, zy); ty < endY; ty += windowHeight) for (let tx = Math.min(ax, zx); tx < endX; tx += windowWidth) {
            const tw = Math.min(windowWidth, endX - tx), th = Math.min(windowHeight, endY - ty);
            const left = boundary(crop.width, tx, sampleX), right = boundary(crop.width, tx + tw, sampleX);
            const top = boundary(crop.height, ty, sampleY), bottom = boundary(crop.height, ty + th, sampleY);
            const x0 = Math.max(bx, rotation === 90 ? crop.height - bottom : rotation === 180 ? crop.width - right : rotation === 270 ? top : left);
            const x1 = Math.min(bx + bw, rotation === 90 ? crop.height - top : rotation === 180 ? crop.width - left : rotation === 270 ? bottom : right);
            const y0 = Math.max(by, rotation === 90 ? left : rotation === 180 ? crop.height - bottom : rotation === 270 ? crop.width - right : top);
            const y1 = Math.min(by + bh, rotation === 90 ? right : rotation === 180 ? crop.height - top : rotation === 270 ? crop.width - left : bottom);
            if (x0 >= x1 || y0 >= y1) continue;
            if (++work % 32 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal?.throwIfAborted();
            const tile = await renderOperationStreamWindow(geometry, stored ?? async function* () {
              for await (const event of page.evaluateSteps(shared, { ...options, chunkBytes, ...(options.splashImageSampling ? { imageRasterScale: scaleX } : {}) })) if (!event.captured) yield event.operation;
            }, { x: tx, y: ty, width: tw, height: th }, { ...options, scale: scaleX, dpiX }, samplerCache);
            for (let dy = y0; dy < y1; dy++) for (let dx = x0; dx < x1; dx++) {
              if (++work % 16384 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
              signal?.throwIfAborted();
              const offset = ((sourceY(dx, dy) - ty) * tw + sourceX(dx, dy) - tx) * 4;
              const destination = ((dy - by) * bw + dx - bx) * 4;
              for (let channel = 0; channel < 4; channel++) buffer[destination + channel] = tile.data[offset + channel]!;
            }
          }
          for (let at = 0; at < bw * bh * 4; at += chunk.length) {
            const bytes = buffer.subarray(at, Math.min(at + chunk.length, bw * bh * 4));
            chunk.set(bytes);
            yield chunk.subarray(0, bytes.length);
          }
        }
      }
    }
    const producer = bands();
    try {
      if (!owned.createAnonymous || !owned.write) throw new PdfError("E_CAPABILITY", "PDF staging requires anonymous retained storage");
      const parent = await resolveFusePath(owned, shared.directory, io);
      if (parent.attr.type !== "directory") throw new PdfError("E_CAPABILITY", "PDF staging parent must be a directory");
      const file = await owned.createAnonymous(parent.ino, 0o600, io);
      let position = 0;
      for await (const buffer of readBytes(producer, signal)) {
        for (let written = 0; written < buffer.length;) {
          const count = await owned.write(file.ino, file.fh, BigInt(position + written), buffer.subarray(written), io);
          signal?.throwIfAborted();
          if (!Number.isSafeInteger(count) || count <= 0 || count > buffer.length - written) throw new PdfError("E_CAPABILITY", "PDF staging write made no progress");
          written += count;
        }
        position += buffer.length;
      }
      const size = output.width * output.height * 4;
      const stat = await owned.getattr(file.ino, file.fh, io);
      if (stat.type !== "file" || stat.size !== BigInt(size)) throw new PdfError("E_CAPABILITY", "PDF staging size mismatch");
      for (let position = 0; position < size;) {
        signal?.throwIfAborted();
        const chunk = new Uint8Array(Math.min(chunkBytes - chunkBytes % 4, size - position));
        let filled = 0;
        while (filled < chunk.length) {
          const bytes = await owned.read(file.ino, file.fh, BigInt(position + filled), chunk.length - filled, io);
          signal?.throwIfAborted();
          if (bytes.length === 0) throw new PdfError("E_PARSE", "Unexpected end of retained PDF pixels");
          if (bytes.length > chunk.length - filled) throw new PdfError("E_CAPABILITY", "PDF backend exceeded requested range");
          chunk.set(bytes, filled); filled += bytes.length;
        }
        position += chunk.length;
        yield chunk;
      }
    } catch (error) { failed = true; throw error; }
    finally {
      // Cancellation can settle the spool before evaluation releases decoded
      // content. Retire the owned producer before its caller closes storage.
      try { await producer.return(); }
      catch (error) { if (!failed) { failed = true; await Promise.reject(error); } }
      finally { try { await owned.destroy(); } catch (error) { if (!failed) await Promise.reject(error); } }
    }
  }
  return { width: output.width, height: output.height, pixels: pixels() };
}
