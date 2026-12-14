import type {PdfEvaluatedImage} from "../ast.js";
import {sampleImageLinear, sampleSplashImage, finishSplashAverage, type SplashImageArea} from "./image-sampling.js";
import {readStoredImagePixels} from "./stored-image-pixels.js";

/** Each reduction level holds two input rows and one output row, never a plane. */
async function* reduceRows(rows: AsyncIterable<Uint8Array>, width: number, height: number, nextWidth: number, nextHeight: number, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const data = new Uint8Array(width * 8), top = data.subarray(0, width * 4), bottom = data.subarray(width * 4);
  const output = new Uint8Array(nextWidth * 4), sample = new Float64Array(4), bitmap = {width, height: 2, data};
  const input = rows[Symbol.asyncIterator]();
  let current = -1, work = 0, failed = false;
  try {
    for (let y = 0; y < nextHeight; y++) {
      const sy = (y + 0.5) * height / nextHeight - 0.5, y0 = Math.floor(sy), y1 = Math.min(height - 1, y0 + 1);
      while (current < y1) {
        signal?.throwIfAborted();
        top.set(bottom);
        const row = await input.next();
        if (row.done || row.value.length !== width * 4) throw new Error("Truncated retained PDF pixels");
        bottom.set(row.value); current++;
      }
      if (y0 === y1) top.set(bottom);
      for (let x = 0; x < nextWidth; x++) {
        if (++work % 16384 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
        sampleImageLinear(bitmap, (x + 0.5) * width / nextWidth - 0.5, sy - y0, sample);
        for (let c = 0; c < 4; c++) output[x * 4 + c] = Math.round(sample[c]!);
      }
      yield output;
    }
  } catch (error) { failed = true; throw error; }
  finally { try { await input.return?.(); } catch (error) { if (!failed) await Promise.reject(error); } }
}

/** Fixed range cache and one caller-backed reduced plane. The source owner retains
 * all storage; borrowed reads are copied before another read can recycle them. */
export async function prepareRetainedImageSampler(image: PdfEvaluatedImage, widthScale: number, heightScale: number, signal?: AbortSignal) {
  const {storage} = image.storedRgba!;
  let source = image.storedRgba!, width = image.width, height = image.height;
  const {position} = source;
  if (![position, width, height, width * height * 4, position + width * height * 4].every(Number.isSafeInteger) || position < 0 || width <= 0 || height <= 0) throw new RangeError("Invalid retained PDF image dimensions");
  const cache = new Map<number, Uint8Array>(), block = {width:2,height:2,data:new Uint8Array(16)};
  // Cache hits stay synchronous all the way through the raster driver. Only
  // storage misses suspend; each borrowed range is copied before resuming.
  function readPage(offset:number): Uint8Array | Promise<Uint8Array> {
    signal?.throwIfAborted();
    const page = Math.floor(offset / 4096), start = page * 4096;
    const bytes = cache.get(page);
    if (bytes) {
      cache.delete(page); cache.set(page, bytes);
      return bytes;
    }
    const length = Math.min(4096, (source.palette ? Math.ceil(width * height / 8) : width * height * 4) - start);
    return storage.read(source.position + start, length, signal ? {signal} : undefined).then(borrowed => {
      signal?.throwIfAborted();
      if (!(borrowed instanceof Uint8Array) || borrowed.length !== length) throw new Error("Truncated retained PDF pixels");
      const owned = new Uint8Array(borrowed);
      if (cache.size === 4) cache.delete(cache.keys().next().value!);
      cache.set(page, owned);
      return owned;
    });
  }
  function pixel(x:number,y:number,out:Uint8Array | Float64Array,at:number): void | Promise<void> {
    const index = y * width + x, offset = source.palette ? Math.floor(index / 8) : index * 4;
    const bytes = readPage(offset), start = Math.floor(offset / 4096) * 4096;
    if (bytes instanceof Promise) return bytes.then(() => pixel(x,y,out,at));
    if (source.palette) {
      const color = source.palette[(bytes[offset - start]! >>> (7 - index % 8)) & 1]!;
      for (let c = 0; c < 4; c++) out[at + c] = color >>> (24 - c * 8) & 255;
    } else for (let c = 0; c < 4; c++) out[at + c] = bytes[offset - start + c]!;
  }
  function linear(x:number,y:number,out:Float64Array,splash=false,first=0): void | Promise<void> {
    x = Math.max(0, Math.min(width - 1, x)); y = Math.max(0, Math.min(height - 1, y));
    const x0 = Math.floor(x), y0 = Math.floor(y);
    for (let i = first; i < 4; i++) {
      const pending = pixel(Math.min(width - 1, x0 + i % 2), Math.min(height - 1, y0 + Math.floor(i / 2)), block.data, i * 4);
      if (pending) return pending.then(() => linear(x,y,out,splash,i + 1));
    }
    (splash ? sampleSplashImage : sampleImageLinear)(block, x - x0, y - y0, out);
  }
  async function* sourceRows() {
    const row = new Uint8Array(image.width * 4);
    for (let y = 0; y < image.height; y++) {
      for (let at = 0; at < row.length; at += 4096) {
        const length = Math.min(4096, row.length - at);
        const bytes = await readStoredImagePixels(image.storedRgba!, y * row.length + at, length, signal);
        if (bytes.length !== length) throw new Error("Truncated retained PDF pixels");
        row.set(bytes, at);
      }
      yield row;
    }
  }
  let rows: AsyncIterable<Uint8Array> = sourceRows();
  while ((widthScale > 2 && width > 1) || (heightScale > 2 && height > 1)) {
    signal?.throwIfAborted();
    const nextWidth = widthScale > 2 ? Math.ceil(width / 2) : width, nextHeight = heightScale > 2 ? Math.ceil(height / 2) : height;
    rows = reduceRows(rows, width, height, nextWidth, nextHeight, signal);
    widthScale /= width / nextWidth; heightScale /= height / nextHeight;
    width = nextWidth; height = nextHeight;
  }
  if (width !== image.width || height !== image.height) {
    const length = width * height * 4, nextPosition = storage.allocate(length);
    if (!Number.isSafeInteger(nextPosition) || nextPosition < 0 || !Number.isSafeInteger(nextPosition + length)) throw new RangeError("Invalid PDF reduction allocation");
    const output = new Uint8Array(4096);
    let used = 0, written = 0;
    for await (const row of rows) {
      for (let at = 0; at < row.length;) {
        signal?.throwIfAborted();
        const count = Math.min(output.length - used, row.length - at);
        output.set(row.subarray(at, at + count), used); used += count; at += count;
        if (used === output.length) {
          await storage.write(nextPosition + written, output, signal ? {signal} : undefined); written += used; used = 0;
        }
      }
    }
    if (used) await storage.write(nextPosition + written, output.subarray(0, used), signal ? {signal} : undefined);
    signal?.throwIfAborted();
    source = {storage, position: nextPosition};
  }
  // Sum one 1024-column strip over the requested row band. Neighboring output
  // pixels reuse these sums, so each RGBA range is read once during a scanline.
  // The fixed 32 KiB accumulator never retains a source row or image plane.
  let columns: Float64Array | undefined, columnStart = -1, rowStart = -1, rowEnd = -1;
  async function sumColumns(start:number,y0:number,y1:number) {
    columns ??= new Float64Array(1024 * 4);
    columnStart = -1; // A failed read must not leave a partially valid strip.
    columns.fill(0);
    const end = Math.min(width, start + 1024);
    let work = 0;
    for (let y = y0; y < y1; y++) {
      signal?.throwIfAborted();
      if (source.palette) {
        for (let x = start; x < end;) {
          const index = y * width + x, offset = Math.floor(index / 8), pageStart = Math.floor(offset / 4096) * 4096;
          const bytes = await readPage(offset), limit = Math.min(end, (pageStart + bytes.length) * 8 - y * width);
          for (; x < limit; x++) {
            const pixel = y * width + x, color = source.palette[(bytes[Math.floor(pixel / 8) - pageStart]! >>> (7 - pixel % 8)) & 1]!;
            for (let c = 0; c < 4; c++) {
              const at = (x - start) * 4 + c;
              columns[at] = columns[at]! + (color >>> (24 - c * 8) & 255);
            }
          }
        }
      } else {
        const length = (end - start) * 4;
        const bytes = await storage.read(source.position + (y * width + start) * 4, length, signal ? {signal} : undefined);
        signal?.throwIfAborted();
        if (!(bytes instanceof Uint8Array) || bytes.length !== length) throw new Error("Truncated retained PDF pixels");
        // Consume borrowed bytes synchronously, before any read/yield can recycle them.
        for (let at = 0; at < length; at++) columns[at] = columns[at]! + bytes[at]!;
      }
      work += end - start;
      if (work >= 16384) {
        await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); work = 0;
      }
    }
    columnStart = start; rowStart = y0; rowEnd = y1;
  }
  async function area(smooth: SplashImageArea, out: Float64Array): Promise<void> {
    const [x0, y0, x1, y1] = smooth;
    out.fill(0);
    signal?.throwIfAborted();
    for (let x = x0; x < x1;) {
      const start = Math.floor(x / 1024) * 1024, end = Math.min(x1, start + 1024);
      if (columnStart !== start || rowStart !== y0 || rowEnd !== y1) await sumColumns(start, y0, y1);
      for (; x < end; x++) for (let c = 0; c < 4; c++) out[c] = out[c]! + columns![(x - start) * 4 + c]!;
    }
    finishSplashAverage(out, (x1 - x0) * (y1 - y0));
  }
  return {
    sample(u:number,v:number,smooth:boolean | "splash" | SplashImageArea,out:Float64Array):void | Promise<void> {
      if (typeof smooth === "object") return area(smooth,out);
      if (smooth === "splash") return linear(u,v,out,true);
      if (smooth) return linear(u * width - 0.5, (1 - v) * height - 0.5, out);
      return pixel(Math.min(width - 1, Math.max(0, Math.floor(u * width))), Math.min(height - 1, Math.max(0, Math.floor((1 - v) * height))), out, 0);
    }
  };
}
