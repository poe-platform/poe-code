import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { FsError, readBytes, type FuseFileSystem, type FuseStat, type FuseInode, type FuseFileHandle } from "@poe-code/safe-fs/contracts";
import { openFuseFile, scopeFuseFileSystem, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { PdfError } from "./errors.js";
import { PdfMemoryArena, type PdfMemoryBudget } from "./memory-budget.js";

export interface PdfFileSourceOptions {
  /** Shared source-buffer admission. Returned bytes transfer to the caller. */
  readonly memoryBudget?: PdfMemoryBudget;
  /** Maximum individual request and cache page size; defaults to 64 KiB. */
  readonly chunkBytes?: number;
  /** Resident range cache budget; uses one page with a shared memory budget,
   * otherwise inherits safe-fs/storage defaultStorageCacheBytes. */
  readonly cacheBytes?: number;
  /** Input admission limit, checked against the retained handle before reading. */
  readonly maxInputBytes?: number;
  readonly signal?: AbortSignal;
  /** Optional sealed content receipt; checked at acquisition and around reads. */
  readonly expected?: FuseStat;
}

function nonnegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a nonnegative safe integer`);
  }
}

function sourceLimits(options: PdfFileSourceOptions) {
  const chunkBytes = options.chunkBytes ?? 64 * 1024;
  const cacheBytes = options.cacheBytes ?? (options.memoryBudget ? chunkBytes : defaultStorageCacheBytes);
  nonnegativeInteger(chunkBytes, "chunkBytes");
  nonnegativeInteger(cacheBytes, "cacheBytes");
  if (chunkBytes === 0 || cacheBytes < chunkBytes) {
    throw new RangeError("cacheBytes must hold at least one nonempty chunk");
  }
  const maxInputBytes = options.maxInputBytes ?? Infinity;
  if (maxInputBytes !== Infinity) nonnegativeInteger(maxInputBytes, "maxInputBytes");
  return { chunkBytes, cacheBytes, maxInputBytes };
}

async function verifyReceipt(fs: FuseFileSystem, ino: FuseInode, fh: FuseFileHandle, expected: FuseStat, signal?: AbortSignal): Promise<FuseStat> {
  let actual: FuseStat;
  try { actual = await fs.getattr(ino, fh, { ...(signal === undefined ? {} : { signal }), ...(expected.revision === undefined ? {} : { expected: expected.revision }) }); }
  catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof FsError) || error.code !== "EAGAIN") throw error;
    throw new PdfError("E_CAPABILITY", "Retained PDF source changed after sealing");
  }
  if (actual.size !== expected.size || actual.type !== expected.type) {
    throw new PdfError("E_CAPABILITY", "Retained PDF source changed after sealing");
  }
  return actual;
}

/**
 * Random access to one retained safe-fs object, with no pathname reopen or
 * whole-file fallback. Returned chunks are caller-owned. Resident working
 * storage is cacheBytes plus at most three chunkBytes (result, fill and backend
 * response); bytes retained by callers or the injected backend are additional.
 * Retained identity does not turn mutable file contents into a snapshot.
 */
export class PdfFileSource {
  private readonly parserMemory: PdfMemoryArena;
  private readonly cache = new Map<number, { bytes: Uint8Array; release?: (() => void) | undefined }>();
  private pending: Promise<unknown> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private readSignal: { caller: AbortSignal; combined: AbortSignal } | undefined;

  private constructor(
    private readonly fs: FuseFileSystem,
    private readonly ino: FuseInode | undefined,
    private readonly fh: FuseFileHandle | undefined,
    readonly size: number,
    readonly chunkBytes: number,
    private readonly cachePages: number,
    private readonly signal: AbortSignal | undefined,
    private readonly expected: FuseStat | undefined,
    private resident?: Uint8Array,
    readonly memoryBudget?: PdfMemoryBudget,
    private readonly releaseResident?: () => void,
  ) { this.parserMemory = new PdfMemoryArena(memoryBudget); }

  /** Retain parser trees and token scratch until this source closes. Charges
   * conservative 256-byte node slots and lexer growth in 4 KiB arena blocks.
   * Repeated parsing remains charged because callers may retain earlier ASTs.
   * Closing transfers any remaining caller-held values outside this allowance. */
  retainMemory(bytes: number): void { this.parserMemory.retain(bytes); }

  /** Retire parser allocations after their only surviving copy is in backing. */
  releaseMemory(bytes: number): void { this.parserMemory.release(bytes); }

  static async open(fs: FuseFileSystem, path: string, options: PdfFileSourceOptions = {}): Promise<PdfFileSource> {
    const { chunkBytes, cacheBytes, maxInputBytes } = sourceLimits(options);
    const { expected } = options;
    const signal = options.signal ?? new AbortController().signal;
    const io = signal === undefined ? {} : { signal };
    const owned = scopeFuseFileSystem(fs, () => {}, signal);
    try {
      const handle = await openFuseFile(owned, path, { flag: "r", ...io });
      const stat = expected ? await verifyReceipt(owned, handle.ino, handle.fh, expected, signal) : await owned.getattr(handle.ino, handle.fh, io);
      signal?.throwIfAborted();
      if (stat.type !== "file") throw new PdfError("E_CAPABILITY", "PDF source must be a regular file");
      if (stat.size < 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new PdfError("E_LIMIT", "PDF source exceeds the index range");
      if (maxInputBytes !== Infinity && stat.size > BigInt(maxInputBytes)) throw new PdfError("E_LIMIT", "PDF input byte limit exceeded");
      return new PdfFileSource(owned, handle.ino, handle.fh, Number(stat.size), chunkBytes, Math.floor(cacheBytes / chunkBytes), signal, expected, undefined, options.memoryBudget);
    } catch (error) { await owned.destroy().catch(() => {}); throw error; }
  }

  /** Spool into an anonymous retained inode; close retires all storage authority. */
  static async fromStream(fs: FuseFileSystem, directory: string, input: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, options: Omit<PdfFileSourceOptions, "expected"> = {}): Promise<PdfFileSource> {
    const { chunkBytes, cacheBytes, maxInputBytes } = sourceLimits(options);
    const signal = options.signal ?? new AbortController().signal;
    const io = signal === undefined ? {} : { signal };
    const owned = scopeFuseFileSystem(fs, () => {}, signal);
    let releaseBuffer: (() => void) | undefined;
    try {
      if (!owned.createAnonymous || !owned.write) throw new PdfError("E_CAPABILITY", "PDF staging requires anonymous retained storage");
      const parent = await resolveFusePath(owned, directory, io);
      if (parent.attr.type !== "directory") throw new PdfError("E_CAPABILITY", "PDF staging parent must be a directory");
      const file = await owned.createAnonymous(parent.ino, 0o600, io);
      releaseBuffer = options.memoryBudget?.reserve(2 * chunkBytes);
      const buffer = new Uint8Array(chunkBytes);
      let written = 0, buffered = 0;
      const flush = async () => {
        for (let position = 0; position < buffered;) {
          const chunk = buffer.slice(position, buffered);
          const count = await owned.write!(file.ino, file.fh, BigInt(written), chunk, io);
          signal?.throwIfAborted();
          if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new PdfError("E_CAPABILITY", "PDF staging write made no progress");
          position += count;
          written += count;
        }
        buffered = 0;
      };
      const stream: AsyncIterable<Uint8Array> = Symbol.asyncIterator in input
        ? input : { async *[Symbol.asyncIterator]() { yield* input; } };
      for await (const bytes of readBytes(stream, signal)) {
        if (bytes.length > Math.min(maxInputBytes, Number.MAX_SAFE_INTEGER) - written - buffered) throw new PdfError("E_LIMIT", "PDF input byte limit exceeded");
        for (let position = 0; position < bytes.length;) {
          const count = Math.min(bytes.length - position, chunkBytes - buffered);
          buffer.set(bytes.subarray(position, position + count), buffered);
          position += count;
          buffered += count;
          if (buffered === chunkBytes) await flush();
        }
      }
      await flush();
      const expected = await owned.getattr(file.ino, file.fh, io);
      if (expected.type !== "file" || expected.size !== BigInt(written)) throw new PdfError("E_CAPABILITY", "PDF staging size mismatch");
      return new PdfFileSource(owned, file.ino, file.fh, written, chunkBytes, Math.floor(cacheBytes / chunkBytes), signal, expected, undefined, options.memoryBudget);
    } catch (error) { await owned.destroy().catch(() => {}); throw error; }
    finally { releaseBuffer?.(); }
  }

  /** Keep at most one decoded input window. Larger streams retain the normal
   * caller-backed spool and revision checks. Resident bytes are private copies,
   * not a cache of a mutable source, and live until close. */
  static async fromDecodedStream(fs: FuseFileSystem, directory: string, input: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, options: Omit<PdfFileSourceOptions, "expected"> = {}): Promise<PdfFileSource> {
    const { chunkBytes, cacheBytes, maxInputBytes } = sourceLimits(options);
    const signal = options.signal ?? new AbortController().signal;
    const stream: AsyncIterable<Uint8Array> = Symbol.asyncIterator in input ? input : { async *[Symbol.asyncIterator]() { yield* input; } };
    const chunks = readBytes(stream, signal)[Symbol.asyncIterator]();
    let releaseBuffer: (() => void) | undefined;
    let result: PdfFileSource | undefined, size = 0, failed = false;
    try {
      releaseBuffer = options.memoryBudget?.reserve(chunkBytes);
      const buffer = new Uint8Array(chunkBytes);
      for (;;) {
        const next = await chunks.next();
        if (next.done) break;
        const bytes = next.value;
        if (bytes.length > maxInputBytes - size) throw new PdfError("E_LIMIT", "PDF input byte limit exceeded");
        if (bytes.length > chunkBytes - size) {
          async function* remainder() {
            yield buffer.subarray(0, size); yield bytes;
            for (;;) { const next = await chunks.next(); if (next.done) return; yield next.value; }
          }
          result = await PdfFileSource.fromStream(fs, directory, remainder(), options);
          return result;
        }
        buffer.set(bytes, size); size += bytes.length;
      }
      signal.throwIfAborted();
      result = new PdfFileSource(scopeFuseFileSystem(fs, () => {}, signal), undefined, undefined,
        size, chunkBytes, Math.floor(cacheBytes / chunkBytes), signal, undefined, buffer.subarray(0, size), options.memoryBudget, releaseBuffer);
      releaseBuffer = undefined;
      return result;
    } catch (error) { failed = true; throw error; }
    finally {
      releaseBuffer?.();
      await chunks.return?.(undefined).catch(async error => {
        await result?.close().catch(() => {});
        if (!failed) throw error;
      });
    }
  }

  /** Read at most chunkBytes. Short reads occur only at the admitted file end. */
  async read(position: number, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
    nonnegativeInteger(position, "position");
    nonnegativeInteger(maxBytes, "maxBytes");
    if (maxBytes > this.chunkBytes) throw new PdfError("E_LIMIT", "PDF range exceeds chunk byte limit");
    if (this.closing) throw new PdfError("E_CAPABILITY", "PDF source is closed");
    // Decoded windows are private immutable copies. Reading one has no cache
    // mutation or backend I/O to serialize, and finishes before close can run.
    if (this.resident) {
      this.signal?.throwIfAborted();
      signal?.throwIfAborted();
      const length = Math.min(maxBytes, Math.max(0, this.size - position));
      const releaseResult = this.memoryBudget?.reserve(length);
      try { return this.resident.slice(position, position + length); }
      finally { releaseResult?.(); }
    }
    const operation = this.pending.then(async () => {
      this.signal?.throwIfAborted();
      signal?.throwIfAborted();
      // A document traversal has its own close signal. Reuse its combination
      // with the source lifetime, retaining only the most recent caller.
      let activeSignal = signal ?? this.signal;
      if (this.signal && signal && this.signal !== signal) {
        if (this.readSignal?.caller !== signal)
          this.readSignal = { caller: signal, combined: AbortSignal.any([this.signal, signal]) };
        activeSignal = this.readSignal.combined;
      }
      const io = activeSignal === undefined ? {} : { signal: activeSignal };
      if (this.expected) {
        await verifyReceipt(this.fs, this.ino!, this.fh!, this.expected, activeSignal);
        activeSignal?.throwIfAborted();
      }
      const length = Math.min(maxBytes, Math.max(0, this.size - position));
      const releaseResult = this.memoryBudget?.reserve(length);
      try {
        const result = new Uint8Array(length);
        let copied = 0;
        while (copied < length) {
          activeSignal?.throwIfAborted();
          const offset = position + copied;
          const pageStart = Math.floor(offset / this.chunkBytes) * this.chunkBytes;
          const cached = this.cache.get(pageStart);
          let page: Uint8Array;
          if (cached) {
            this.cache.delete(pageStart);
            this.cache.set(pageStart, cached);
            page = cached.bytes;
          } else {
            // Evict before allocation, including when the previous request failed.
            if (this.cache.size >= this.cachePages) {
              const oldest = this.cache.keys().next().value!;
              this.cache.get(oldest)!.release?.();
              this.cache.delete(oldest);
            }
            const pageLength = Math.min(this.chunkBytes, this.size - pageStart);
            const releasePage = this.memoryBudget?.reserve(pageLength);
            try {
              page = new Uint8Array(pageLength);
              let filled = 0;
              while (filled < page.length) {
                activeSignal?.throwIfAborted();
                const releaseRead = this.memoryBudget?.reserve(page.length - filled);
                try {
                  const bytes = await this.fs.read(this.ino!, this.fh!, BigInt(pageStart + filled), page.length - filled, io);
                  activeSignal?.throwIfAborted();
                  if (bytes.length === 0) throw new PdfError("E_PARSE", "Unexpected end of retained PDF source");
                  if (bytes.length > page.length - filled) {
                    throw new PdfError("E_CAPABILITY", "PDF backend exceeded requested range");
                  }
                  page.set(bytes, filled);
                  filled += bytes.length;
                  if (this.expected) {
                    await verifyReceipt(this.fs, this.ino!, this.fh!, this.expected, activeSignal);
                    activeSignal?.throwIfAborted();
                  }
                } finally { releaseRead?.(); }
              }
              this.cache.set(pageStart, { bytes: page, release: releasePage });
            } catch (error) { releasePage?.(); throw error; }
          }
          const from = offset - pageStart;
          const count = Math.min(length - copied, page.length - from);
          result.set(page.subarray(from, from + count), copied);
          copied += count;
        }
        return result;
      } finally { releaseResult?.(); }
    });
    // A failed request must neither poison later requests nor retain its result.
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }

  /** Pull-based range streaming: one read per consumer request, no read-ahead. */
  async *stream(position = 0, length = this.size - position, signal?: AbortSignal): AsyncGenerator<Uint8Array, void, void> {
    this.signal?.throwIfAborted();
    signal?.throwIfAborted();
    if (this.closing) throw new PdfError("E_CAPABILITY", "PDF source is closed");
    nonnegativeInteger(position, "position");
    nonnegativeInteger(length, "length");
    if (position > this.size || length > this.size - position) throw new RangeError("PDF stream range exceeds file size");
    let remaining = length;
    while (remaining > 0) {
      const bytes = await this.read(position, Math.min(remaining, this.chunkBytes), signal);
      yield bytes;
      position += bytes.length;
      remaining -= bytes.length;
    }
  }

  /** Drop cached ranges after accepted reads, preserving the retained identity.
   * Useful when switching between inputs without keeping inactive caches live. */
  releaseCache(): Promise<void> {
    if (this.closing) return Promise.reject(new PdfError("E_CAPABILITY", "PDF source is closed"));
    const operation = this.pending.then(() => {
      for (const page of this.cache.values()) page.release?.();
      this.cache.clear();
    });
    this.pending = operation;
    return operation;
  }

  /** Accepted reads finish before closing; subsequent requests are rejected. */
  close(): Promise<void> {
    this.closing ??= this.pending.then(async () => {
      for (const page of this.cache.values()) page.release?.();
      this.cache.clear();
      this.resident = undefined;
      this.readSignal = undefined;
      this.releaseResident?.();
      this.parserMemory.close();
      await this.fs.destroy();
    });
    return this.closing;
  }
}
