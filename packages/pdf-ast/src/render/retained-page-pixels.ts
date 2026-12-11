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
      if (!owned.createAnonymous || !owned.write) throw new PdfError("E_CAPABILITY", "PDF staging requires anonymous retained storage");
      const parent = await resolveFusePath(owned, shared.directory, io);
      if (parent.attr.type !== "directory") throw new PdfError("E_CAPABILITY", "PDF staging parent must be a directory");
      const file = await owned.createAnonymous(parent.ino, 0o600, io);
      const sampleX = (x: number) => resample ? Math.min(width - 1, Math.floor(((crop.x + x) / width) * width)) : crop.x + x;
      const sampleY = (y: number) => resample ? Math.min(height - 1, Math.floor(((crop.y + y) / targetHeight) * height)) : crop.y + y;
      // Find the output interval sampling this source tile. Binary search uses
      // the same rounding as pixel sampling, including fractional DPI edges.
      const boundary = (end: number, at: number, sample: (value: number) => number) => {
        let start = 0;
        while (start < end) {
          const middle = start + Math.floor((end - start) / 2);
          if (sample(middle) < at) start = middle + 1;
          else end = middle;
        }
        return start;
      };
      const buffer = new Uint8Array(chunkBytes - chunkBytes % 4);
      let tx = 0, ty = 0, work = 0;
      for await (const tile of readBytes(producer, signal)) {
        const tw = Math.min(tileSize, width - tx), th = Math.min(tileSize, height - ty);
        const left = boundary(crop.width, tx, sampleX), right = boundary(crop.width, tx + tw, sampleX);
        const top = boundary(crop.height, ty, sampleY), bottom = boundary(crop.height, ty + th, sampleY);
        const x0 = rotation === 90 ? crop.height - bottom : rotation === 180 ? crop.width - right : rotation === 270 ? top : left;
        const x1 = rotation === 90 ? crop.height - top : rotation === 180 ? crop.width - left : rotation === 270 ? bottom : right;
        const y0 = rotation === 90 ? left : rotation === 180 ? crop.height - bottom : rotation === 270 ? crop.width - right : top;
        const y1 = rotation === 90 ? right : rotation === 180 ? crop.height - top : rotation === 270 ? crop.width - left : bottom;
        // Scatter each transformed tile directly into row-major caller storage.
        // Every output byte is written once; no row-sized buffer or page cache.
        for (let dy = Math.max(y0, output.y); dy < Math.min(y1, output.y + output.height); dy++) {
          const end = Math.min(x1, output.x + output.width);
          for (let dx = Math.max(x0, output.x); dx < end;) {
            const start = dx;
            let used = 0;
            while (dx < end && used < buffer.length) {
              if (++work % 16384 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
              signal?.throwIfAborted();
              const cx = rotation === 90 ? dy : rotation === 180 ? crop.width - 1 - dx : rotation === 270 ? crop.width - 1 - dy : dx;
              const cy = rotation === 90 ? crop.height - 1 - dx : rotation === 180 ? crop.height - 1 - dy : rotation === 270 ? dx : dy;
              const offset = ((sampleY(cy) - ty) * tw + sampleX(cx) - tx) * 4;
              for (let channel = 0; channel < 4; channel++) buffer[used++] = tile[offset + channel]!;
              dx++;
            }
            const position = ((dy - output.y) * output.width + start - output.x) * 4;
            for (let written = 0; written < used;) {
              const count = await owned.write(file.ino, file.fh, BigInt(position + written), buffer.subarray(written, used), io);
              signal?.throwIfAborted();
              if (!Number.isSafeInteger(count) || count <= 0 || count > used - written) throw new PdfError("E_CAPABILITY", "PDF staging write made no progress");
              written += count;
            }
          }
        }
        tx += tileSize;
        if (tx >= width) { tx = 0; ty += tileSize; }
      }
      const size = output.width * output.height * 4;
      const stat = await owned.getattr(file.ino, file.fh, io);
      if (stat.type !== "file" || stat.size !== BigInt(size)) throw new PdfError("E_CAPABILITY", "PDF staging size mismatch");
      for (let position = 0; position < size;) {
        signal?.throwIfAborted();
        const chunk = new Uint8Array(Math.min(buffer.length, size - position));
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
