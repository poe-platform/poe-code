import type { PdfPixelStorage } from "../ast.js";
import type { Jbig2StoredBitmap } from "../vendor/pdfjs-image-decoders.mjs";
import { PdfError } from "../errors.js";
import type { PdfFileSource } from "../source.js";
import { Jbig2Image } from "../vendor/pdfjs-image-decoders.mjs";

export interface PdfRetainedJbig2Options {
  /** Caller-owned packed page, text/halftone region and pattern backing. Symbol state is admitted separately. */
  readonly bitmapStorage?: PdfPixelStorage;
  readonly globals?: PdfFileSource | undefined;
  /** Conservative fixed input-cache and cumulative decoder state, plus one RGBA
   * row. Caller-owned source caches are additional memory. */
  readonly maxWorkingBytes?: number;
  /** Admit intrinsic encoded/decoder allocations to a containing owner before
   * allocation. Row scratch is separate; the owner releases admitted state. */
  readonly onDecoderAllocation?: (bytes: number) => void;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}
function limit(value: number | undefined, name: string) {
  if (value === undefined || value === Infinity) return Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Invalid ${name}`);
  return value;
}
/** JBIG2 reads encoded input through fixed caches and retains admitted symbol/region decoder state and packed
 * page pixels, optionally in caller backing with fixed scratch. Only one output row is expanded. Both sources stay caller-owned
 * and may close after open(); close() releases decoder references and cancels pending row reads. */
export class PdfRetainedJbig2 {
  private constructor(private pixels: Uint8Array | Uint8ClampedArray | Jbig2StoredBitmap | undefined,
    readonly width: number, readonly height: number,
    /** Conservative admitted parse allocation, not measured heap. */
    readonly decoderBytes: number, private readonly maximum: number,
    private readonly controller: AbortController, private readonly signal?: AbortSignal, private readonly storage?: PdfPixelStorage) {}

  static async open(source: PdfFileSource, fallbackWidth: number, fallbackHeight: number,
    options: PdfRetainedJbig2Options = {}): Promise<PdfRetainedJbig2> {
    const controller = new AbortController();
    options = {...options, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal};
    const maximum = limit(options.maxWorkingBytes, "maxWorkingBytes");
    const outputMaximum = limit(options.maxOutputBytes, "maxOutputBytes");
    let allocated = 0;
    function charge(bytes: number) {
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > maximum - allocated) throw new PdfError("E_LIMIT", "JBIG2 working byte limit exceeded");
      options.onDecoderAllocation?.(bytes);
      allocated += bytes;
    }
    function dimensions(width: number, height: number) {
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 0 || height < 0) throw new PdfError("E_PARSE", "Invalid JBIG2 dimensions");
      if (!Number.isSafeInteger(width * height) || width * height > Math.floor(outputMaximum / 4)) throw new PdfError("E_LIMIT", "JBIG2 output byte limit exceeded");
    }
    options.signal?.throwIfAborted(); dimensions(fallbackWidth, fallbackHeight);
    const inputs = [source, ...(options.globals ? [options.globals] : [])].map(input => {
      if (!Number.isSafeInteger(input.size) || input.size < 0 || !Number.isSafeInteger(input.chunkBytes) || input.chunkBytes < 1)
        throw new RangeError("Invalid JBIG2 source range");
      const chunkBytes = Math.min(4096, input.chunkBytes, input.size);
      charge(chunkBytes * 3 + 256);
      return {input, chunkBytes, data: {length: input.size}, bytes: new Uint8Array(), start: -1};
    });
    async function read(index: number, position: number): Promise<number | undefined> {
      options.signal?.throwIfAborted();
      const cache = inputs[index]!;
      if (position < 0 || position >= cache.input.size) return undefined;
      if (position < cache.start || position >= cache.start + cache.bytes.length) {
        const length = Math.min(cache.chunkBytes, cache.input.size - position);
        const bytes = await cache.input.read(position, length, options.signal);
        options.signal?.throwIfAborted();
        if (bytes.length !== length) throw new PdfError("E_PARSE", "Incomplete JBIG2 source range");
        cache.bytes = bytes.slice(); cache.start = position;
      }
      return cache.bytes[position - cache.start];
    }
    if (source.size < 11) throw new PdfError("E_PARSE", "Invalid JBIG2 stream");
    let standalone = true;
    const signature = [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < signature.length; i++) if (await read(0, i) !== signature[i]) {standalone = false; break;}
    const pageBytes = 4096, cachePages = 16;
    // Cache pages, a borrowed read and its owned copy, and bounded metadata.
    if (options.bitmapStorage) charge(pageBytes * (cachePages + 2) + 4096);
    const decoder = new Jbig2Image(dimensions, charge, {storedBitmap: options.bitmapStorage !== undefined});
    const pages = new Map<number, {position: number; bytes: Uint8Array; dirty: boolean}>();
    let arenaPosition = 0, arenaEnd = 0;
    const selected = options.signal ? {signal: options.signal} : undefined;
    async function flush(selectedPages = [...pages.values()].sort((a, b) => a.position - b.position)) {
      for (const page of selectedPages) if (page.dirty) {await options.bitmapStorage!.write(page.position, page.bytes, selected); page.dirty = false;}
    }
    async function loadPage(position: number, fill?: number) {
      let page = pages.get(position);
      if (!page) {
        if (pages.size === cachePages) {
          const oldest = pages.values().next().value!;
          if (oldest.dirty) {
            const start = Math.floor(oldest.position / 16384) * 16384;
            await flush([...pages.values()].filter(page => page.position >= start && page.position < start + 16384));
          }
          pages.delete(oldest.position);
        }
        let bytes: Uint8Array;
        if (fill !== undefined) bytes = new Uint8Array(pageBytes).fill(fill);
        else {
          const borrowed = await options.bitmapStorage!.read(position, pageBytes, selected);
          options.signal?.throwIfAborted();
          if (borrowed.length !== pageBytes) throw new PdfError("E_PARSE", "Incomplete JBIG2 bitmap read");
          bytes = borrowed.slice();
        }
        page = {position, bytes, dirty: fill !== undefined};
      }
      pages.delete(position); pages.set(position, page);
      return page;
    }
    const chunks = options.globals ? [{data: inputs[1]!.data, start: 0, end: inputs[1]!.data.length}] : [];
    chunks.push({data: inputs[0]!.data, start: 0, end: source.size});
    const program = standalone ? decoder.parseSteps(inputs[0]!.data, {packed: true}) : decoder.parseChunksSteps(chunks);
    let step = program.next(), requests = 0;
    try {
      while (!step.done) {
        options.signal?.throwIfAborted();
        if (++requests % 4096 === 0) {await new Promise<void>(resolve => setTimeout(resolve, 0)); options.signal?.throwIfAborted();}
        const request = step.value;
        if ("kind" in request) {
          const storage = options.bitmapStorage!;
          if (request.kind === "bitmap-allocate") {
            const {length, fill} = request;
            if (!Number.isSafeInteger(length) || length < 0) throw new PdfError("E_LIMIT", "Invalid JBIG2 bitmap size");
            // Pack small symbols and numeric records into shared pages. Reserve
            // complete aligned pages so every cached read is caller-owned, even
            // when a symbol occupies only a few bytes. Numeric records align to 8.
            let position = Math.ceil(arenaPosition / 8) * 8;
            if (length > arenaEnd - position) {
              const reserved = Math.max(16384, Math.ceil(length / pageBytes) * pageBytes);
              if (!Number.isSafeInteger(reserved + pageBytes - 1)) throw new PdfError("E_LIMIT", "Invalid JBIG2 bitmap size");
              const start = storage.allocate(reserved + pageBytes - 1);
              if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(start + reserved + pageBytes - 1)) throw new PdfError("E_LIMIT", "Invalid JBIG2 bitmap allocation");
              position = Math.ceil(start / pageBytes) * pageBytes;
              arenaEnd = position + reserved;
              for (let at = position; at < arenaEnd; at += pageBytes) {
                options.signal?.throwIfAborted();
                await loadPage(at, fill);
                if ((at - position) % 65536 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
              }
            } else {
              for (let at = position; at < position + length;) {
                options.signal?.throwIfAborted();
                const start = Math.floor(at / pageBytes) * pageBytes;
                const page = await loadPage(start), end = Math.min(position + length, start + pageBytes);
                page.bytes.fill(fill, at - start, end - start); page.dirty = true;
                at = end;
              }
            }
            arenaPosition = position + length;
            step = program.next(position);
          } else {
            const bitmap = "bitmap" in request ? request.bitmap : request.buffer, offset = request.offset;
            const numeric = request.kind === "number-read" || request.kind === "number-write";
            if (numeric && (!Number.isSafeInteger(offset) || offset < 0 || offset % 8 !== 0 || offset + 8 > bitmap.length))
              throw new PdfError("E_PARSE", "Invalid JBIG2 table offset");
            let value: number | undefined;
            if (Number.isInteger(offset) && offset >= 0 && offset < bitmap.length) {
              const absolute = bitmap.position + offset, position = Math.floor(absolute / pageBytes) * pageBytes;
              // Cache hits remain synchronous; only misses suspend pixel decoding.
              let page = pages.get(position);
              if (!page) page = await loadPage(position);
              else { pages.delete(position); pages.set(position, page); }
              const at = absolute - position;
              value = page.bytes[at];
              if (request.kind === "number-read" || request.kind === "number-write") {
                const view = new DataView(page.bytes.buffer, page.bytes.byteOffset, page.bytes.byteLength);
                if (request.kind === "number-read") value = view.getFloat64(at, true);
                else {view.setFloat64(at, request.value, true); page.dirty = true;}
              } else if (request.kind === "bitmap-update") {
                page.bytes[at] = request.operator === "or" ? value! | request.mask : value! ^ request.mask;
                page.dirty = true;
              }
            }
            step = program.next(value);
          }
          continue;
        }
        const index = inputs.findIndex(input => input.data === request.source);
        if (index < 0) throw new PdfError("E_PARSE", "Unknown JBIG2 source");
        step = program.next(await read(index, request.position));
      }
      await flush();
      options.signal?.throwIfAborted();
    } finally {program.return(undefined as never);}
    const pixels = step.value;
    const width = standalone ? decoder.width : fallbackWidth, height = standalone ? decoder.height : fallbackHeight;
    dimensions(width, height);
    if (!pixels || width <= 0 || height <= 0 || pixels.length !== Math.ceil(width / 8) * height) throw new PdfError("E_PARSE", "JBIG2 bitmap dimensions do not match decoded data");
    return new PdfRetainedJbig2(pixels, width, height, allocated, maximum, controller, options.signal, options.bitmapStorage);
  }

  async *rows(): AsyncGenerator<Uint8Array, void, void> {
    let cached = new Uint8Array(), start = -1;
    for (let y = 0; y < this.height; y++) {
      this.signal?.throwIfAborted();
      if (!this.pixels) throw new PdfError("E_CAPABILITY", "Retained JBIG2 decoder is closed");
      if (this.width * 4 > this.maximum - this.decoderBytes) throw new PdfError("E_LIMIT", "JBIG2 row working byte limit exceeded");
      const row = new Uint8Array(this.width * 4);
      for (let x = 0; x < this.width; x++) {
        const offset = y * Math.ceil(this.width / 8) + (x >> 3);
        let byte: number;
        if ("position" in this.pixels) {
          if (offset < start || offset >= start + cached.length) {
            const length = Math.min(4096, this.pixels.length - offset);
            const bytes = await this.storage!.read(this.pixels.position + offset, length, this.signal ? {signal: this.signal} : undefined);
            this.signal?.throwIfAborted();
            if (!this.pixels) throw new PdfError("E_CAPABILITY", "Retained JBIG2 decoder is closed");
            if (bytes.length !== length) throw new PdfError("E_PARSE", "Incomplete JBIG2 bitmap row");
            cached = bytes.slice(); start = offset;
          }
          byte = cached[offset - start]!;
        } else byte = this.pixels[offset]!;
        const lum = (byte >> (7 - (x & 7))) & 1 ? 0 : 255;
        row[x * 4] = lum; row[x * 4 + 1] = lum; row[x * 4 + 2] = lum; row[x * 4 + 3] = 255;
      }
      yield row;
    }
  }
  close(): void { this.pixels = undefined; this.controller.abort(new PdfError("E_CAPABILITY", "Retained JBIG2 decoder is closed")); }
}
