import type { PdfRetainedPage } from "../retained-document.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfRetainedPageEvaluationOptions } from "../content/retained-page.js";
import { PdfFileSource } from "../source.js";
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

/** Render one bounded window at a time into caller-backed tile storage, then
 * read transformed pixels without allocating the full page or collecting paints.
 * With caller-owned image backing, evaluate once and replay stored paints per
 * tile. Otherwise replay evaluation. Nested captures/resources retain their own
 * admission contracts. Tile storage is acquired lazily and owned by the iterator. */
export async function renderRetainedPagePixels(page: PdfRetainedPage, storage: PdfIndexStorage,
  options: PdfRetainedPixelOptions = {}): Promise<PdfRetainedPixels> {
  const { signal } = options; signal?.throwIfAborted();
  const tileSize = options.tileSize ?? 128, chunkBytes = options.chunkBytes ?? 65536;
  const maximum = options.maxPixelWorkingBytes ?? Infinity;
  if (!Number.isSafeInteger(tileSize) || tileSize < 1 || !Number.isSafeInteger(chunkBytes) || chunkBytes < 4
    || (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0))) throw new RangeError("Invalid retained pixel limits");
  const cachePages = Math.min(8, Math.max(1, Math.floor((maximum - tileSize * tileSize * 4) / chunkBytes) - 5));
  const scratch = tileSize * tileSize * 4 + chunkBytes * (5 + cachePages);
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
    let source: PdfFileSource | undefined, failed = false;
    async function* tiles() {
      let work = 0;
      const samplerCache: RetainedImageSamplerCache = {};
      const paints = options.imageStorage ? new StoredOperationsWriter(options.imageStorage, signal) : undefined;
      if (paints) for await (const event of page.evaluateSteps(shared, { ...options, chunkBytes })) {
        const operation = event.operation;
        if (!event.captured && !(options.hideText && (operation.kind === "glyph" || operation.textSource))) await paints.append(operation);
        if (++work % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
      }
      const stored = paints?.snapshot();
      for (let y = 0; y < height; y += tileSize) for (let x = 0; x < width; x += tileSize) {
        if (++work % 32 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
        const tile = await renderOperationStreamWindow(geometry, stored ?? async function* () {
          for await (const event of page.evaluateSteps(shared, { ...options, chunkBytes })) if (!event.captured) yield event.operation;
        }, { x, y, width: Math.min(tileSize, width - x), height: Math.min(tileSize, height - y) }, { ...options, scale: scaleX, dpiX }, samplerCache);
        yield tile.data;
      }
    }
    const producer = tiles();
    try {
      source = await PdfFileSource.fromStream(shared.fs, shared.directory, producer, { chunkBytes, cacheBytes: chunkBytes, ...(signal ? { signal } : {}) });
      const cache = new Map<number, Uint8Array>();
      let buffer = new Uint8Array(chunkBytes - chunkBytes % 4), used = 0, work = 0;
      for (let y = 0; y < output.height; y++) for (let x = 0; x < output.width; x++) {
        if (++work % 16384 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
        const dx = x + output.x, dy = y + output.y;
        const cx = rotation === 90 ? dy : rotation === 180 ? crop.width - 1 - dx : rotation === 270 ? crop.width - 1 - dy : dx;
        const cy = rotation === 90 ? crop.height - 1 - dx : rotation === 180 ? crop.height - 1 - dy : rotation === 270 ? dx : dy;
        const sx = resample ? Math.min(width - 1, Math.floor(((crop.x + cx) / width) * width)) : crop.x + cx;
        const sy = resample ? Math.min(height - 1, Math.floor(((crop.y + cy) / targetHeight) * height)) : crop.y + cy;
        const tx = Math.floor(sx / tileSize) * tileSize, ty = Math.floor(sy / tileSize) * tileSize;
        const tw = Math.min(tileSize, width - tx), th = Math.min(tileSize, height - ty);
        const offset = (ty * width + tx * th + (sy - ty) * tw + sx - tx) * 4;
        for (let channel = 0; channel < 4; channel++) {
          const position = offset + channel;
          const cachedAt = Math.floor(position / chunkBytes) * chunkBytes;
          let cached = cache.get(cachedAt);
          if (cached) cache.delete(cachedAt);
          else {
            // Row traversal revisits adjacent tiles. Retain a fixed set of owned
            // blocks rather than reopening the same tile on every output row.
            if (cache.size === cachePages) cache.delete(cache.keys().next().value!);
            cached = await source.read(cachedAt, chunkBytes, signal);
          }
          cache.set(cachedAt, cached);
          buffer[used++] = cached[position - cachedAt]!;
        }
        if (used === buffer.length) { yield buffer; buffer = new Uint8Array(buffer.length); used = 0; }
      }
      if (used) yield buffer.subarray(0, used);
    } catch (error) { failed = true; throw error; }
    finally {
      // Cancellation can settle the spool before evaluation releases decoded
      // content. Retire the owned producer before its caller closes storage.
      try { await producer.return(); }
      catch (error) { if (!failed) { failed = true; await Promise.reject(error); } }
      finally { try { await source?.close(); } catch (error) { if (!failed) await Promise.reject(error); } }
    }
  }
  return { width: output.width, height: output.height, pixels: pixels() };
}
