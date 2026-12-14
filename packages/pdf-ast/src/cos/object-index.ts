import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { listenForAbort } from "@poe-code/safe-fs/contracts";
import type { PdfXRefEntry } from "../ast.js";
import { PdfError } from "../errors.js";
import { PdfFileSource } from "../source.js";
import type { PdfMemoryBudget } from "../memory-budget.js";

const recordBytes = 32;

export interface PdfIndexStorage {
  readonly fs: FuseFileSystem;
  readonly directory: string;
  readonly memoryBudget?: PdfMemoryBudget | undefined;
}
export interface PdfObjectIndexOptions {
  /** Across revisions first wins; within one revision last wins. */
  readonly duplicate?: "first" | "last";
  readonly runEntries?: number;
  readonly chunkBytes?: number;
  /** Per-map budget for source and search ranges; inherits defaultStorageCacheBytes. */
  readonly cacheBytes?: number;
  readonly maxEntries?: number;
  /** Aggregate live staged bytes, including both inputs and output during merges. */
  readonly maxStagingBytes?: number;
  readonly signal?: AbortSignal;
}

function integer(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Invalid ${name}`);
  return value;
}
function budget(value: number | undefined, name: string): number {
  return value === undefined || value === Infinity ? Infinity : integer(value, name);
}

function fields(entry: PdfXRefEntry): readonly [number, number, number, number] {
  const key = integer(entry.objectNumber, "PDF object number");
  if (entry.type === "free") return [key, integer(entry.nextFreeObjectNumber ?? 0, "free object number"), integer(entry.generationNumber ?? 0, "generation number"), 0];
  if (entry.type === "uncompressed") return [key, integer(entry.offset!, "object offset"), integer(entry.generationNumber ?? 0, "generation number"), 1];
  if (entry.type === "compressed") return [key, integer(entry.objectStreamNumber!, "object stream number"), integer(entry.indexInStream ?? entry.indexInObjectStream!, "object stream index"), 2];
  throw new PdfError("E_PARSE", "Invalid PDF cross-reference entry type");
}

function decode(bytes: Uint8Array, offset = 0): PdfXRefEntry {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, recordBytes);
  const objectNumber = view.getFloat64(0);
  const first = view.getFloat64(8);
  const second = view.getFloat64(16);
  const type = view.getFloat64(24);
  if (type === 0) return { objectNumber, type: "free", nextFreeObjectNumber: first, generationNumber: second };
  if (type === 1) return { objectNumber, type: "uncompressed", offset: first, generationNumber: second };
  if (type === 2) return { objectNumber, type: "compressed", objectStreamNumber: first, indexInStream: second };
  throw new PdfError("E_PARSE", "Invalid staged PDF index record");
}

async function* encode(entries: Iterable<PdfXRefEntry> | AsyncIterable<PdfXRefEntry>, chunkBytes: number): AsyncGenerator<Uint8Array> {
  let bytes = new Uint8Array(chunkBytes);
  let offset = 0;
  for await (const entry of entries) {
    const view = new DataView(bytes.buffer, offset, recordBytes);
    const values = fields(entry);
    for (let i = 0; i < values.length; i++) view.setFloat64(i * 8, values[i]!);
    offset += recordBytes;
    if (offset === bytes.length) { yield bytes; bytes = new Uint8Array(chunkBytes); offset = 0; }
  }
  if (offset) yield bytes.subarray(0, offset);
}

async function* records(source: PdfFileSource, signal?: AbortSignal): AsyncGenerator<PdfXRefEntry> {
  for await (const bytes of source.stream(0, source.size, signal)) {
    if (bytes.length % recordBytes !== 0) throw new PdfError("E_PARSE", "Truncated staged PDF index");
    for (let offset = 0; offset < bytes.length; offset += recordBytes) { signal?.throwIfAborted(); yield decode(bytes, offset); }
  }
}

async function* merge(first: PdfFileSource, second: PdfFileSource, duplicate: "first" | "last", signal?: AbortSignal): AsyncGenerator<PdfXRefEntry> {
  const left = records(first, signal);
  const right = records(second, signal);
  try {
    let a = await left.next();
    let b = await right.next();
    let turns = 0;
    while (!a.done || !b.done) {
      signal?.throwIfAborted();
      if (!a.done && (b.done || a.value.objectNumber <= b.value.objectNumber)) {
        const equal = !b.done && a.value.objectNumber === b.value.objectNumber;
        yield equal && duplicate === "last" && !b.done ? b.value : a.value;
        if (equal) b = await right.next();
        a = await left.next();
      } else if (!b.done) { yield b.value; b = await right.next(); }
      if (++turns % 1024 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } finally { await left.return(undefined); await right.return(undefined); }
}

/** Immutable cross-reference index in caller-authorized storage. Input order is
 * newest first; the first occurrence wins by default, including free-entry
 * tombstones. Use duplicate: "last" for rows within one revision. Construction
 * keeps one sort batch and two merge windows in memory. Dormant
 * runs retain empty caches; at most 53 levels exist for safe-integer counts. */
export class PdfObjectIndex {
  private closing: Promise<void> | undefined;
  // Batch lookups in owned immutable index pages. Keep terminal search blocks
  // resident: compressed members alternate with their distant container entry.
  private readonly ranges = new Map<number, { first: number; last: number; count: number; bytes: Uint8Array; release?: (() => void) | undefined }>();
  private constructor(private readonly source: PdfFileSource, private readonly signal: AbortSignal | undefined,
    private readonly cachePages: number, private readonly memoryBudget?: PdfMemoryBudget) {}
  get size(): number { return this.source.size / recordBytes; }

  static async build(input: Iterable<PdfXRefEntry> | AsyncIterable<PdfXRefEntry>, storage: PdfIndexStorage,
    options: PdfObjectIndexOptions = {}): Promise<PdfObjectIndex> {
    const duplicate = options.duplicate ?? "first";
    if (duplicate !== "first" && duplicate !== "last") throw new RangeError("Invalid PDF index duplicate policy");
    const runEntries = integer(options.runEntries ?? 2048, "runEntries");
    const cacheBytes = integer(options.cacheBytes ?? defaultStorageCacheBytes, "cacheBytes");
    // Index construction and merge passes stream whole runs. Match source I/O
    // batches while retaining the caller's resident-byte and explicit page limits.
    const chunkBytes = integer(options.chunkBytes ?? (cacheBytes < 64 * 1024 ? 4 * 1024 : 64 * 1024), "chunkBytes");
    if (!runEntries || chunkBytes < recordBytes || chunkBytes % recordBytes !== 0 || cacheBytes < chunkBytes) throw new RangeError("Invalid PDF index batch/cache sizes");
    const maxEntries = budget(options.maxEntries, "maxEntries");
    const maxStagingBytes = budget(options.maxStagingBytes, "maxStagingBytes");
    const { signal } = options;
    signal?.throwIfAborted();
    // Scalar sort records, sort scratch, encoder and two suspended merge windows.
    const releaseWorking = storage.memoryBudget?.reserve(runEntries * 128 + chunkBytes * 3);
    const owned = new Set<PdfFileSource>();
    const levels: (PdfFileSource | undefined)[] = [];
    let stagedBytes = 0;
    let admitted = 0;
    let batch: PdfXRefEntry[] = [];
    const dispose = async (source: PdfFileSource) => {
      try { await source.close(); }
      finally { owned.delete(source); stagedBytes -= source.size; }
    };
    const stage = async (entries: Iterable<PdfXRefEntry> | AsyncIterable<PdfXRefEntry>) => {
      let reserved = 0;
      async function* chunks() {
        for await (const bytes of encode(entries, chunkBytes)) {
          signal?.throwIfAborted();
          if (bytes.length > Math.min(maxStagingBytes, Number.MAX_SAFE_INTEGER) - stagedBytes) throw new PdfError("E_LIMIT", "PDF index staging byte limit exceeded");
          stagedBytes += bytes.length;
          reserved += bytes.length;
          yield bytes;
        }
      }
      try {
        // A small immutable run fits the existing input window. Larger runs
        // spill to caller backing with the same limits and sealed receipts.
        const source = await PdfFileSource.fromDecodedStream(storage.fs, storage.directory, chunks(), { chunkBytes, cacheBytes, ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), ...(signal ? { signal } : {}) });
        owned.add(source);
        return source;
      } catch (error) { stagedBytes -= reserved; throw error; }
    };
    const flush = async () => {
      async function* orderedBatches(): AsyncGenerator<PdfXRefEntry> {
        let previous = -1;
        while (batch.length) {
          // Adjacent nonoverlapping batches already form one sorted run. Write
          // them once; overlapping revisions still use the ordinary merge path.
          if (batch[0]!.objectNumber <= previous) return;
          for (const entry of batch) if (entry.objectNumber !== previous) { previous = entry.objectNumber; yield entry; }
          batch = [];
          await fill();
        }
      }
      let run = await stage(orderedBatches());
      let level = 0;
      while (levels[level]) {
        const earlier = levels[level]!;
        const combined = await stage(merge(earlier, run, duplicate, signal));
        await dispose(earlier);
        await dispose(run);
        levels[level++] = undefined;
        run = combined;
      }
      levels[level] = run;
    };
    const iterator = Symbol.asyncIterator in input ? input[Symbol.asyncIterator]() : input[Symbol.iterator]();
    let ended = false;
    // Each pending pull owns its cancellation promise. Reusing one never-settled
    // race promise would retain a reaction for every entry in the document.
    const next = async () => {
      signal?.throwIfAborted();
      if (!signal) return iterator.next();
      let dispose = () => {};
      const cancelled = new Promise<never>((ignored, reject) => {
        dispose = listenForAbort(signal, () => reject(signal.reason));
      });
      const pending = Promise.resolve().then(() => { signal.throwIfAborted(); return iterator.next(); });
      try { return await Promise.race([pending, cancelled]); }
      finally { dispose(); }
    };
    const fill = async () => {
      while (!ended && batch.length < runEntries) {
        const step = await next();
        signal?.throwIfAborted();
        if (step.done) { ended = true; break; }
        if (admitted >= Math.min(maxEntries, Number.MAX_SAFE_INTEGER)) throw new PdfError("E_LIMIT", "PDF index entry limit exceeded");
        admitted++;
        // Normalize and own scalar fields before advancing a reusable producer.
        const values = fields(step.value);
        const entry: PdfXRefEntry = step.value.type === "compressed"
          ? { objectNumber: values[0], type: "compressed", objectStreamNumber: values[1], indexInStream: values[2] }
          : step.value.type === "free"
            ? { objectNumber: values[0], type: "free", nextFreeObjectNumber: values[1], generationNumber: values[2] }
            : { objectNumber: values[0], type: "uncompressed", offset: values[1], generationNumber: values[2] };
        batch.push(entry);
        if (admitted % 1024 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      // Stable sort preserves row order; reversing selects the last duplicate.
      if (duplicate === "last") batch.reverse();
      batch.sort((a, b) => a.objectNumber - b.objectNumber);
    };
    try {
      await fill();
      while (batch.length) await flush();
      let result: PdfFileSource | undefined;
      for (let level = levels.length - 1; level >= 0; level--) {
        const run = levels[level];
        if (!run) continue;
        if (!result) result = run;
        else {
          const combined = await stage(merge(result, run, duplicate, signal));
          await dispose(result);
          await dispose(run);
          result = combined;
        }
      }
      result ??= await stage([]);
      signal?.throwIfAborted();
      owned.delete(result);
      return new PdfObjectIndex(result, signal, Math.floor(cacheBytes / chunkBytes), storage.memoryBudget);
    } catch (error) {
      for (const source of owned) { try { await source.close(); } catch { /* Preserve the primary failure. */ } }
      throw error;
    } finally {
      releaseWorking?.();
      if (!ended) {
        // An asynchronous generator may queue return behind a pending next.
        // Observe its rejection without making cancellation wait on upstream.
        try {
          const returning = iterator.return?.();
          if (returning) {
            if (signal?.aborted) void Promise.resolve(returning).catch(() => {});
            else await returning;
          }
        } catch { /* Preserve the primary failure. */ }
      }
    }
  }

  async get(objectNumber: number, signal?: AbortSignal): Promise<PdfXRefEntry | undefined> {
    integer(objectNumber, "PDF object number");
    this.assertOpen(signal);
    let low = 0;
    let high = this.size;
    for (const [start, range] of this.ranges) {
      if (objectNumber >= range.first && objectNumber <= range.last) {
        low = start; high = start + range.count; break;
      }
    }
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      const perBlock = this.source.chunkBytes / recordBytes;
      const start = Math.floor(middle / perBlock) * perBlock;
      const cached = this.ranges.get(start);
      if (!cached && this.ranges.size >= this.cachePages) {
        const oldest = this.ranges.keys().next().value!;
        this.ranges.get(oldest)!.release?.(); this.ranges.delete(oldest);
      }
      let release = cached ? undefined : this.memoryBudget?.reserve(Math.min(this.source.chunkBytes, this.source.size - start * recordBytes));
      try {
      const bytes = cached?.bytes ?? await this.source.read(start * recordBytes, this.source.chunkBytes, signal);
      this.assertOpen(signal);
      const count = bytes.length / recordBytes;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const first = cached?.first ?? view.getFloat64(0);
      const last = cached?.last ?? view.getFloat64(bytes.length - recordBytes);
      if (objectNumber >= first && objectNumber <= last) {
        this.ranges.delete(start);
        this.ranges.set(start, { first, last, count, bytes, release: cached?.release ?? release });
        release = undefined;
      }
      // Check the sealed source when fetching a block, then search its owned bytes.
      // Per-record reads turn an in-memory cache hit into a remote stat call.
      let left = 0, right = bytes.length / recordBytes;
      while (left < right) {
        const at = left + Math.floor((right - left) / 2);
        // Staging already validated these immutable records. Search only their
        // keys and materialize the payload once, for the matching entry.
        const key = view.getFloat64(at * recordBytes);
        if (key === objectNumber) return decode(bytes, at * recordBytes);
        if (key < objectNumber) left = at + 1;
        else right = at;
      }
      if (left === 0) high = start;
      else if (left === bytes.length / recordBytes) low = start + left;
      else return undefined;
      } finally { release?.(); }
    }
    return undefined;
  }

  private assertOpen(signal?: AbortSignal): void {
    this.signal?.throwIfAborted();
    signal?.throwIfAborted();
    if (this.closing) throw new PdfError("E_CAPABILITY", "PDF object index is closed");
  }

  async *entries(signal?: AbortSignal): AsyncGenerator<PdfXRefEntry> {
    this.assertOpen(signal);
    for await (const entry of records(this.source, signal)) {
      this.assertOpen(signal);
      yield entry;
    }
  }
  close(): Promise<void> {
    for (const range of this.ranges.values()) range.release?.();
    this.ranges.clear();
    this.closing ??= this.source.close();
    return this.closing;
  }
}
