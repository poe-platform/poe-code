import { transformPathSegment } from "./path-transform.js";
import type { PdfPathSegment, PdfPixelStorage, PdfStoredPath } from "../ast.js";

const BLOCK_BYTES = 4096, RECORD_BYTES = 49, RECORDS = Math.floor((BLOCK_BYTES - 8) / RECORD_BYTES);
// One byte identifies the segment; coordinates retain all IEEE-754 bits.
const kinds = ["close", "move", "line", "cubic", "rect"] as const;

/** Bounded linked blocks avoid an in-memory block index, including when
 * nested parsers interleave allocations in the caller's backing store.
 * Allocate on flush so short glyphs do not each reserve an entire block. */
export class StoredPathWriter {
  private readonly view: DataView;
  private first = -1;
  private position = -1;
  private used = 0;
  private count = 0;
  private finished = false;
  private readonly bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  /** Scratch may be reused only after this writer has finished. */
  constructor(private readonly storage: PdfPixelStorage, private readonly signal?: AbortSignal,
    private readonly bytes = new Uint8Array(BLOCK_BYTES)) {
    if (bytes.length !== BLOCK_BYTES) throw new RangeError("Invalid PDF path scratch size");
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private async flush(): Promise<void> {
    const length = 8 + this.used * RECORD_BYTES;
    const at = this.storage.allocate(length);
    if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(at + length)) throw new RangeError("Invalid PDF path allocation");
    if (this.position !== -1) {
      this.view.setFloat64(0, at, true);
      await this.storage.write(this.position, this.bytes.subarray(0, 8), this.signal ? {signal:this.signal} : undefined);
    } else this.first = at;
    this.view.setFloat64(0, -1, true);
    await this.storage.write(at, this.bytes.subarray(0, length), this.signal ? {signal:this.signal} : undefined);
    this.position = at; this.used = 0;
  }
  append(segment: PdfPathSegment): void | Promise<void> {
    this.signal?.throwIfAborted();
    if (this.finished) throw new Error("PDF path is already finished");
    if (this.used === RECORDS) return this.flush().then(() => this.append(segment));
    const at = 8 + this.used++ * RECORD_BYTES;
    this.view.setUint8(at, kinds.indexOf(segment.kind));
    if (segment.kind !== "close") {
      const x = segment.x, y = segment.y;
      this.view.setFloat64(at + 1, x, true); this.view.setFloat64(at + 9, y, true);
      this.include(x, y);
      if (segment.kind === "cubic") {
        const x1 = segment.x1, y1 = segment.y1, x2 = segment.x2, y2 = segment.y2;
        this.view.setFloat64(at + 17, x1, true); this.view.setFloat64(at + 25, y1, true);
        this.view.setFloat64(at + 33, x2, true); this.view.setFloat64(at + 41, y2, true);
        this.include(x1, y1); this.include(x2, y2);
      } else if (segment.kind === "rect") {
        const width = segment.width, height = segment.height;
        this.view.setFloat64(at + 17, width, true); this.view.setFloat64(at + 25, height, true);
        this.include(x + width, y + height);
      }
    }
    this.count++;
  }
  private include(x: number, y: number): void {
    this.bounds[0] = Math.min(this.bounds[0], x); this.bounds[1] = Math.min(this.bounds[1], y);
    this.bounds[2] = Math.max(this.bounds[2], x); this.bounds[3] = Math.max(this.bounds[3], y);
  }
  async finish(): Promise<PdfStoredPath> {
    this.signal?.throwIfAborted();
    if (this.finished) throw new Error("PDF path is already finished");
    this.finished = true;
    if (this.used) await this.flush();
    return {kind:"stored-path",storage:this.storage,position:this.first,count:this.count,bounds:this.bounds};
  }
}

export async function* readStoredPath(path: PdfStoredPath, signal?: AbortSignal): AsyncGenerator<PdfPathSegment> {
  for await (const block of readStoredPathBlocks(path, signal)) yield* block;
}

/** Preserve the async iterator API for sequential content consumers. */
export async function* readStoredPathBlocks(path: PdfStoredPath, signal?: AbortSignal): AsyncGenerator<Iterable<PdfPathSegment>> {
  for (const read of readStoredPathBlockSteps(path, signal)) yield await read();
}

/** Let the raster driver await backing reads directly, without an async generator
 * resume for each block. Each fulfilled read owns its bounded decode buffer;
 * resident records decode synchronously without per-segment generator frames. */
export function* readStoredPathBlockSteps(path: PdfStoredPath, signal?: AbortSignal): Generator<() => Promise<Iterable<PdfPathSegment>>, void, void> {
  let position = path.position, remaining = path.count;
  while (remaining > 0) {
    const count = Math.min(RECORDS, remaining), length = 8 + count * RECORD_BYTES;
    yield async () => {
      signal?.throwIfAborted();
      if (!Number.isSafeInteger(position) || position < 0) throw new Error("Invalid PDF path block");
      // The capability may reuse its read buffer while a consumer is suspended.
      const bytes = (await path.storage.read(position, length, signal ? {signal} : undefined)).slice();
      signal?.throwIfAborted();
      if (bytes.length !== length) throw new Error("Incomplete PDF path block");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      position = view.getFloat64(0, true);
      return { [Symbol.iterator]() { return new StoredPathCursor(view, count, path, signal); } };
    };
    remaining -= count;
  }
}

/** Decoder methods are shared across blocks; each cursor owns only its position. */
class StoredPathCursor implements IterableIterator<PdfPathSegment> {
  private i = 0;
  private placed: Iterator<PdfPathSegment> | undefined;
  private finished = false;
  constructor(private readonly view: DataView, private readonly count: number,
    private readonly path: PdfStoredPath, private readonly signal?: AbortSignal) {}
  [Symbol.iterator](): IterableIterator<PdfPathSegment> { return this; }
  next(): IteratorResult<PdfPathSegment> {
    if (this.finished) return { done: true, value: undefined };
    try {
      if (this.placed) {
        const next = this.placed.next();
        if (!next.done) return next;
        this.placed = undefined;
      }
      if (this.i === this.count) { this.finished = true; return { done: true, value: undefined }; }
      this.signal?.throwIfAborted();
      const at = 8 + this.i++ * RECORD_BYTES, kind = kinds[this.view.getUint8(at)];
      let segment: PdfPathSegment;
      if (kind === "close") segment = {kind};
      else if (kind === "move" || kind === "line" || kind === "cubic") {
        const x = this.view.getFloat64(at + 1, true), y = this.view.getFloat64(at + 9, true), m = this.path.matrix;
        // Decode straight into the placed segment, without intermediate points
        // or an unplaced segment. Preserve the shared transform's arithmetic.
        const placedX = m ? x * m[0] + y * m[2] + m[4] : x;
        const placedY = m ? x * m[1] + y * m[3] + m[5] : y;
        if (kind === "cubic") {
          const x1 = this.view.getFloat64(at + 17, true), y1 = this.view.getFloat64(at + 25, true);
          const x2 = this.view.getFloat64(at + 33, true), y2 = this.view.getFloat64(at + 41, true);
          segment = { kind, x: placedX, y: placedY,
            x1: m ? x1 * m[0] + y1 * m[2] + m[4] : x1,
            y1: m ? x1 * m[1] + y1 * m[3] + m[5] : y1,
            x2: m ? x2 * m[0] + y2 * m[2] + m[4] : x2,
            y2: m ? x2 * m[1] + y2 * m[3] + m[5] : y2 };
        } else segment = { kind, x: placedX, y: placedY };
      }
      else if (kind === "rect") {
        segment = { kind, x: this.view.getFloat64(at + 1, true), y: this.view.getFloat64(at + 9, true),
          width: this.view.getFloat64(at + 17, true), height: this.view.getFloat64(at + 25, true) };
        if (this.path.matrix) {
          this.placed = transformPathSegment(segment, this.path.matrix)[Symbol.iterator]();
          return this.placed.next();
        }
      }
      else throw new Error("Invalid PDF path record");
      return { done: false, value: segment };
    } catch (error) { this.finished = true; this.placed = undefined; throw error; }
  }
  return(): IteratorResult<PdfPathSegment> {
    this.finished = true; this.placed = undefined;
    return { done: true, value: undefined };
  }
}
