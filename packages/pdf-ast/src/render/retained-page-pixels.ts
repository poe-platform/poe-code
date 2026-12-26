import { retainedWindowScratch } from "./retained-window-scratch.js";
import type { PdfRetainedPage } from "../retained-document.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfRetainedPageEvaluationOptions } from "../content/retained-page.js";
import { readBytes } from "@poe-code/safe-fs/contracts";
import { PdfStagingStorage } from "../staging-budget.js";
import { PdfError } from "../errors.js";
import { operationEffects, StoredOperationsWriter } from "../content/stored-operations.js";
import { getBitmapCropRect, getRasterCropRect, getDisplayListCropBox, getRotatedRasterOrigin, renderOperationStreamWindow, type RenderToPngOptions, type RetainedImageSamplerCache } from "./raster.js";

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

/** Render and stream one bounded output band at a time without allocating
 * the full page, collecting paints, or spooling pixels a second time.
 * With caller-owned image backing, evaluate once and replay stored paints per
 * tile. Otherwise replay evaluation. Nested captures/resources retain their own
 * admission contracts. Each yielded pixel chunk belongs to its consumer. */
export async function renderRetainedPagePixels(page: PdfRetainedPage, storage: PdfIndexStorage,
  options: PdfRetainedPixelOptions = {}): Promise<PdfRetainedPixels> {
  const { signal } = options; signal?.throwIfAborted();
  const tileSize = options.tileSize ?? 128, chunkBytes = options.chunkBytes ?? 65536;
  const maximum = options.maxPixelWorkingBytes ?? Infinity;
  if (!Number.isSafeInteger(tileSize) || tileSize < 1 || !Number.isSafeInteger(chunkBytes) || chunkBytes < 4
    || (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0))) throw new RangeError("Invalid retained pixel limits");
  const scratch = tileSize * tileSize * (options.overprint ? 9 : 4) + chunkBytes * 6;
  if (!Number.isSafeInteger(scratch) || scratch > maximum) throw new PdfError("E_LIMIT", "PDF pixel driver working byte limit exceeded");
  const attributes = await page.attributes(); signal?.throwIfAborted();
  const [x0, y0, x1, y1] = attributes.mediaBox;
  const geometry = { width: Math.abs(x1 - x0), height: Math.abs(y1 - y0), origin: [Math.min(x0, x1), Math.min(y0, y1)] as const, rotation: attributes.rotation };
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
  const width = Math.max(1, extent(geometry.width, scaleX, dpiX)), height = Math.max(1, extent(geometry.height, scaleY, dpiY));
  if (![scaleX, scaleY].every(value => Number.isFinite(value) && value > 0)
    || ![width, height, width * height * 4].every(Number.isSafeInteger)) throw new RangeError("Invalid retained raster dimensions");
  let crop = { x: 0, y: 0, width, height };
  let box: readonly [number, number, number, number] = [0, 0, geometry.width, geometry.height];
  if (options.useCropBox) {
    box = getDisplayListCropBox({ ...geometry, cropBox: [attributes.cropBox[0] - geometry.origin[0], attributes.cropBox[1] - geometry.origin[1], attributes.cropBox[2] - geometry.origin[0], attributes.cropBox[3] - geometry.origin[1]] });
    crop = getBitmapCropRect(width, height, { x: box[0] * scaleX, y: (geometry.height - box[3]) * scaleY, width: extent(box[2] - box[0], scaleX, dpiX), height: extent(box[3] - box[1], scaleY, dpiY) });
  }
  const rasterGeometry = { ...geometry, origin: getRotatedRasterOrigin(geometry, crop, scaleX, scaleY, box) };
  const rotation = attributes.rotation, quarter = rotation === 90 || rotation === 270;
  const rotated = { width: quarter ? crop.height : crop.width, height: quarter ? crop.width : crop.height };
  const output = options.cropRect ? getRasterCropRect(rotated.width, rotated.height, options.cropRect) : { x: 0, y: 0, ...rotated };
  if (![output.x, output.y, output.width, output.height, output.width * output.height * 4].every(Number.isSafeInteger)) throw new RangeError("Invalid retained raster dimensions");
  const padded = output.x < 0 || output.y < 0;
  const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
  async function* pixels(): AsyncGenerator<Uint8Array, void, void> {
    let failed = false;
    async function* bands() {
      let work = 0, yieldedAt = performance.now(), yieldedAfter = 0;
      const samplerCache: RetainedImageSamplerCache = {};
      retainedWindowScratch.set(samplerCache, {});
      const paints = options.imageStorage ? new StoredOperationsWriter(options.imageStorage, signal) : undefined;
      if (paints) for await (const event of page.evaluateSteps(shared, { ...options, glyphsAsPaths: true, chunkBytes, ...(options.splashImageSampling ? { imageRasterScale: scaleX } : {}) })) {
        const operation = event.operation;
        const glyph = operation.kind === "glyph" ? operation.value : undefined;
        const path = operation.kind === "path" ? operation.value : glyph?.outline;
        // Empty replay bounds need no capture unless they carry compositing
        // effects. Evaluation still applies text clipping and graphics state.
        const unpainted = ((path && !path.fillColor && !path.strokeColor) ||
          (glyph && (glyph.renderMode === 3 || (!glyph.outline && !glyph.unicode.trim())))) && !operationEffects(operation);
        if (!event.captured && !unpainted && !(options.hideText && (operation.kind === "glyph" || (operation.kind === "path" && operation.glyphOutline) || operation.textSource))) {
          // Raster replay needs the painted outline, not the glyph's extraction
          // labels, metrics or duplicate placement. Leave fallback glyphs intact.
          if (glyph?.outline && glyph.renderMode !== 3 && glyph.blendMode === glyph.outline.blendMode) {
            await paints.append({ kind: "path", glyphOutline: true, textSource: operation.textSource, value: {
              ...glyph.outline, transferMaps: glyph.transferMaps, clipPaths: glyph.clipPaths,
              storedClipPaths: glyph.storedClipPaths, clipImages: glyph.clipImages, softMask: glyph.softMask
            } });
          } else await paints.append(operation);
        }
        // Resolved storage promises do not let timers run. Check elapsed time
        // every 256 events, with a hard work bound even on coarse clocks.
        if (++work % 256 === 0 && (work - yieldedAfter >= 4096 || performance.now() - yieldedAt >= 8)) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          yieldedAt = performance.now(); yieldedAfter = work;
        }
        signal?.throwIfAborted();
      }
      const stored = paints?.snapshot();
      const sourceX = (x: number, y: number) => crop.x + (rotation === 90 ? y : rotation === 180 ? crop.width - 1 - x : rotation === 270 ? crop.width - 1 - y : x);
      const sourceY = (x: number, y: number) => crop.y + (rotation === 90 ? crop.height - 1 - x : rotation === 180 ? crop.height - 1 - y : rotation === 270 ? x : y);
      const chunk = new Uint8Array(chunkBytes - chunkBytes % 4);
      // An unrotated full-width window is already in output order. Stream it
      // directly instead of reserving a second band and halving the window.
      const direct = !padded && rotation === 0 && output.width <= tileSize * tileSize;
      // The removed spool left four I/O chunks available in the admitted scratch.
      // Share those with the band/window pair without increasing either the
      // window area or total driver budget (two bands plus two I/O chunks).
      const bandBytes = Math.min(output.width * output.height * 4, tileSize * tileSize * 4,
        direct ? Infinity : Math.floor(tileSize * tileSize / 2) * 4 + chunk.length * 2);
      let buffer: Uint8Array = direct ? chunk : bandBytes <= chunk.length ? chunk : new Uint8Array(bandBytes);
      const windowPixels = Math.min(tileSize * tileSize, bandBytes / 4);
      const bandWidth = Math.min(output.width, bandBytes / 4);
      const bandHeight = Math.max(1, Math.floor(bandBytes / (output.width * 4)));
      // Full-width bands coalesce adjacent windows. Rows wider than the buffer
      // are split horizontally; neither path allocates page-sized scratch.
      for (let by = output.y; by < output.y + output.height; by += bandHeight) {
        const bh = Math.min(bandHeight, output.y + output.height - by);
        for (let bx = output.x; bx < output.x + output.width; bx += bandWidth) {
          const bw = Math.min(bandWidth, output.x + output.width - bx);
          if (padded) {
            if (++work % 32 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal?.throwIfAborted();
            const bg = options.background ?? { r: 1, g: 1, b: 1 };
            const pixel = options.transparent ? [0, 0, 0, 0] : [Math.round(bg.r * 255), Math.round(bg.g * 255), Math.round(bg.b * 255), 255];
            for (let at = 0; at < bw * bh * 4; at += 4) buffer.set(pixel, at);
          }
          const ax = sourceX(bx, by), ay = sourceY(bx, by);
          const zx = sourceX(bx + bw - 1, by + bh - 1), zy = sourceY(bx + bw - 1, by + bh - 1);
          const endX = Math.max(ax, zx) + 1, endY = Math.max(ay, zy) + 1;
          // Reshape windows to fill a thin band without increasing their pixel
          // area. This avoids multiplying paint replays as page width grows.
          const windowWidth = Math.min(endX - Math.min(ax, zx), Math.floor(windowPixels / Math.min(tileSize, windowPixels, endY - Math.min(ay, zy))));
          const windowHeight = Math.min(endY - Math.min(ay, zy), Math.floor(windowPixels / windowWidth));
          for (let ty = Math.min(ay, zy); ty < endY; ty += windowHeight) for (let tx = Math.min(ax, zx); tx < endX; tx += windowWidth) {
            const tw = Math.min(windowWidth, endX - tx), th = Math.min(windowHeight, endY - ty);
            const left = Math.max(0, tx - crop.x), right = Math.min(crop.width, tx + tw - crop.x);
            const top = Math.max(0, ty - crop.y), bottom = Math.min(crop.height, ty + th - crop.y);
            const x0 = Math.max(bx, rotation === 90 ? crop.height - bottom : rotation === 180 ? crop.width - right : rotation === 270 ? top : left);
            const x1 = Math.min(bx + bw, rotation === 90 ? crop.height - top : rotation === 180 ? crop.width - left : rotation === 270 ? bottom : right);
            const y0 = Math.max(by, rotation === 90 ? left : rotation === 180 ? crop.height - bottom : rotation === 270 ? crop.width - right : top);
            const y1 = Math.min(by + bh, rotation === 90 ? right : rotation === 180 ? crop.height - top : rotation === 270 ? crop.width - left : bottom);
            if (x0 >= x1 || y0 >= y1) continue;
            if (++work % 32 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal?.throwIfAborted();
            const rx = Math.max(crop.x, tx), ry = Math.max(crop.y, ty);
            const rw = Math.min(crop.x + crop.width, tx + tw) - rx, rh = Math.min(crop.y + crop.height, ty + th) - ry;
            const tile = await renderOperationStreamWindow(rasterGeometry, stored ?? async function* () {
              for await (const event of page.evaluateSteps(shared, { ...options, glyphsAsPaths: true, chunkBytes, ...(options.splashImageSampling ? { imageRasterScale: scaleX } : {}) })) if (!event.captured) yield event.operation;
            }, { x: rx, y: ry, width: rw, height: rh }, { ...options, scale: scaleX, dpiX, dpiY: dpiY ?? scaleY * 72 }, samplerCache);
            if (direct) buffer = tile.data;
            else if (rotation === 0) {
              for (let dy = y0; dy < y1; dy++) {
                signal?.throwIfAborted();
                const at = ((crop.y + dy - ry) * rw + crop.x + x0 - rx) * 4;
                buffer.set(tile.data.subarray(at, at + (x1 - x0) * 4), ((dy - by) * bw + x0 - bx) * 4);
              }
            } else for (let dy = y0; dy < y1; dy++) for (let dx = x0; dx < x1; dx++) {
              if (++work % 16384 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
              signal?.throwIfAborted();
              const offset = ((sourceY(dx, dy) - ry) * rw + sourceX(dx, dy) - rx) * 4;
              const destination = ((dy - by) * bw + dx - bx) * 4;
              for (let channel = 0; channel < 4; channel++) buffer[destination + channel] = tile.data[offset + channel]!;
            }
          }
          for (let at = 0; at < bw * bh * 4; at += chunk.length) {
            const bytes = buffer.subarray(at, Math.min(at + chunk.length, bw * bh * 4));
            yield bytes;
          }
          if (direct) buffer = chunk;
        }
      }
    }
    const release = storage.memoryBudget?.reserve(scratch);
    const producer = bands();
    try {
      for await (const buffer of readBytes(producer, signal)) yield buffer.slice();
    } catch (error) { failed = true; throw error; }
    finally {
      // A cancelled read can settle before evaluation releases its resources.
      try { await producer.return(); }
      catch (error) { if (!failed) await Promise.reject(error); }
      finally { release?.(); }
    }
  }
  return { width: output.width, height: output.height, pixels: pixels() };
}
