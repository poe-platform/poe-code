import { decodeStoredRecord, readStoredRecord, writeStoredRecord } from "./stored-record.js";
import type { PdfPaintOperation, PdfPixelStorage, PdfStoredOperations } from "../ast.js";

const BLOCK_BYTES = 4096, HEADER_BYTES = 40, ENTRY_BYTES = 42, ENTRIES = Math.floor((BLOCK_BYTES - HEADER_BYTES) / ENTRY_BYTES);

/** Bit 1: blend effects; bit 2: soft masks; bit 4: paints requiring raster composition. */
export function operationEffects(operation: PdfPaintOperation): number {
  const value = operation.value;
  let effects =
    (operation.kind !== "group" && operation.value.transferMaps ? 4 : 0) |
    (value.softMask ? 2 : 0) |
    (value.blendMode && value.blendMode !== "Normal" && value.blendMode !== "Compatible" ? 1 : 0);
  if (operation.kind === "group") {
    let children = operation.value.storedOperations?.effects ?? 0;
    for (const child of operation.value.operations) children |= operationEffects(child);
    if (operation.value.knockout || (operation.value.isolated === false && children & 3)) effects |= 4;
    effects |= children;
  }
  return effects;
}

/** Captures retain one operation's metadata at a time, independently of capture
 * length. Geometry, pixels and nested captures remain descriptors in the same
 * caller backing. Linked 4 KiB index blocks pack record addresses and conservative
 * fill bounds so skipping off-window paints never loads their metadata pages.
 * Individual font/resource metadata has separate ownership. */
export class StoredOperationsWriter {
  private first = -1;
  private last = -1;
  private count = 0;
  private effects = 0;
  private readonly bounds = [Infinity, Infinity, -Infinity, -Infinity];
  private readonly scratch = new Uint8Array(4096);
  private readonly header = this.scratch.subarray(0, HEADER_BYTES);
  private readonly entry = this.scratch.subarray(0, ENTRY_BYTES);
  private readonly view = new DataView(this.scratch.buffer);
  constructor(
    private readonly storage: PdfPixelStorage,
    private readonly signal?: AbortSignal
  ) {}
  async append(operation: PdfPaintOperation): Promise<void> {
    const record = await writeStoredRecord(this.storage, operation, -1, this.signal, this.scratch);
    const recordBytes = 16 + this.view.getFloat64(8, true);
    // Record writes have settled, so their scratch can hold the index entry.
    const header = this.header, view = this.view;
    const entry = this.count % ENTRIES;
    if (entry === 0) {
      const position = this.storage.allocate(BLOCK_BYTES);
      if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(position + BLOCK_BYTES))
        throw new RangeError("Invalid capture index allocation");
      // An unfinished block stays unbounded. Finalize the previous block's
      // union when linking its successor, without another write per paint.
      view.setFloat64(0, -1, true);
      for (let i = 0; i < 4; i++) view.setFloat64(8 + i * 8, i < 2 ? -Infinity : Infinity, true);
      await this.storage.write(position, header, this.signal ? { signal: this.signal } : undefined);
      if (this.last >= 0) {
        view.setFloat64(0, position, true);
        for (let i = 0; i < 4; i++) view.setFloat64(8 + i * 8, this.bounds[i]!, true);
        await this.storage.write(this.last, header, this.signal ? { signal: this.signal } : undefined);
      }
      this.bounds[0] = this.bounds[1] = Infinity;
      this.bounds[2] = this.bounds[3] = -Infinity;
      if (this.first < 0) this.first = position;
      this.last = position;
    }
    view.setFloat64(0, record, true);
    const path = operation.kind === "path" ? operation.value : operation.kind === "glyph" ? operation.value.outline : undefined;
    // Only fills have a scale-independent geometric bound. Stroke caps, joins,
    // hairlines, images and groups remain on the conservative replay path.
    let bounds: readonly number[] = [-Infinity, -Infinity, Infinity, Infinity];
    if ((path && !path.fillColor && !path.strokeColor) ||
      (operation.kind === "glyph" && (operation.value.renderMode === 3 ||
        (!operation.value.outline && !operation.value.unicode.trim())))) {
      // Empty outlines and invisible glyphs remain available to full replay.
      bounds = [Infinity, Infinity, -Infinity, -Infinity];
    } else if (path?.fillColor && !path.strokeColor) {
      if (path.storedSegments) bounds = path.storedSegments.bounds;
      else {
        const box = [Infinity, Infinity, -Infinity, -Infinity];
        const include = (x: number, y: number) => {
          box[0] = Math.min(box[0]!, x); box[1] = Math.min(box[1]!, y);
          box[2] = Math.max(box[2]!, x); box[3] = Math.max(box[3]!, y);
        };
        if (path.segments[0]?.kind !== "move" && path.segments[0]?.kind !== "rect") include(0, 0);
        let work = 0;
        for (const segment of path.segments) {
          if (++work % 256 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); this.signal?.throwIfAborted(); }
          if (segment.kind !== "close") include(segment.x, segment.y);
          if (segment.kind === "cubic") { include(segment.x1, segment.y1); include(segment.x2, segment.y2); }
          if (segment.kind === "rect") include(segment.x + segment.width, segment.y + segment.height);
        }
        bounds = box;
      }
    }
    for (let i = 0; i < 4; i++) {
      view.setFloat64(8 + i * 8, bounds[i]!, true);
      this.bounds[i] = i < 2 ? Math.min(this.bounds[i]!, bounds[i]!) : Math.max(this.bounds[i]!, bounds[i]!);
    }
    // A two-byte size combines small record reads; zero keeps large records streamed.
    view.setUint16(40, recordBytes <= BLOCK_BYTES ? recordBytes : 0, true);
    await this.storage.write(this.last + HEADER_BYTES + entry * ENTRY_BYTES, this.entry, this.signal ? { signal: this.signal } : undefined);
    this.signal?.throwIfAborted();
    this.count++;
    this.effects |= operationEffects(operation);
  }
  snapshot(): PdfStoredOperations {
    return {
      kind: "stored-operations",
      storage: this.storage,
      position: this.first,
      count: this.count,
      effects: this.effects
    };
  }
}

export async function* readStoredOperations(
  source: PdfStoredOperations,
  signal?: AbortSignal,
  bounds?: readonly [number, number, number, number]
): AsyncGenerator<PdfPaintOperation> {
  if (!Number.isSafeInteger(source.count) || source.count < 0)
    throw new RangeError("Invalid capture count");
  let position = source.position, yieldedAt = performance.now(), yieldedAfter = 0;
  for (let record = 0; record < source.count; ) {
    if (record - yieldedAfter >= 256 && (record - yieldedAfter + ENTRIES > 4096 || performance.now() - yieldedAt >= 8)) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      yieldedAt = performance.now(); yieldedAfter = record;
    }
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(position) || position < 0) throw new RangeError("Invalid capture index position");
    const count = Math.min(ENTRIES, source.count - record), length = HEADER_BYTES + count * ENTRY_BYTES;
    // Check the block union before copying borrowed entries or scanning paints.
    // An unfinished block stays unbounded, including in earlier snapshots.
    let header = await source.storage.read(position, length, signal ? { signal } : undefined);
    signal?.throwIfAborted();
    if (header.length !== length) throw new Error("Incomplete capture index");
    let view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const next = view.getFloat64(0, true);
    if (bounds && (view.getFloat64(8, true) > bounds[2] || view.getFloat64(16, true) > bounds[3] ||
      view.getFloat64(24, true) < bounds[0] || view.getFloat64(32, true) < bounds[1])) {
      position = next; record += count; continue;
    }
    // Own the entries while record reads and suspended consumers reuse borrowed buffers.
    header = header.slice();
    view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    position = next;
    let batch: Uint8Array | undefined, batchPosition = -1;
    for (let i = 0; i < count; i++, record++) {
      signal?.throwIfAborted();
      const at = HEADER_BYTES + i * ENTRY_BYTES;
      if (bounds && (view.getFloat64(at + 8, true) > bounds[2] || view.getFloat64(at + 16, true) > bounds[3] ||
        view.getFloat64(at + 24, true) < bounds[0] || view.getFloat64(at + 32, true) < bounds[1])) continue;
      const recordPosition = view.getFloat64(at, true), recordBytes = view.getUint16(at + 40, true);
      let decoded: {value: PdfPaintOperation; next: number} | undefined;
      if (recordBytes >= 17 && recordBytes <= BLOCK_BYTES && Number.isSafeInteger(recordPosition) && recordPosition >= 0 &&
          Number.isSafeInteger(recordPosition + recordBytes)) {
        if (!batch || recordPosition < batchPosition || recordPosition + recordBytes > batchPosition + batch.length) {
          // Adjacent visible records share one bounded read. Stop at gaps,
          // invisible paints, large records and index-block boundaries.
          let length = recordBytes;
          for (let j = i + 1; j < count; j++) {
            const entry = HEADER_BYTES + j * ENTRY_BYTES, size = view.getUint16(entry + 40, true);
            if (size < 17 || length + size > BLOCK_BYTES || view.getFloat64(entry, true) !== recordPosition + length ||
                !Number.isSafeInteger(recordPosition + length + size) ||
                (bounds && (view.getFloat64(entry + 8, true) > bounds[2] || view.getFloat64(entry + 16, true) > bounds[3] ||
                  view.getFloat64(entry + 24, true) < bounds[0] || view.getFloat64(entry + 32, true) < bounds[1]))) break;
            length += size;
          }
          batch = undefined;
          if (length > recordBytes) {
            const bytes = await source.storage.read(recordPosition, length, signal ? { signal } : undefined);
            signal?.throwIfAborted();
            if (bytes.length !== length) throw new Error(bytes.length < 16 ? "Incomplete capture header" : "Incomplete capture record");
            // Consumers read paths between paints and may recycle capability
            // buffers. Own only this encoded page, never a decoded paint list.
            batch = bytes.slice(); batchPosition = recordPosition;
          }
        }
        if (batch) decoded = decodeStoredRecord<PdfPaintOperation>(source.storage,
          batch.subarray(recordPosition - batchPosition, recordPosition - batchPosition + recordBytes));
      }
      const { value } = decoded ?? await readStoredRecord<PdfPaintOperation>(source.storage, recordPosition, signal, recordBytes || undefined);
      yield value;
    }
  }
}
