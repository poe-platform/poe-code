import { PagedStorage, type PagedStorageCache } from "@poe-code/safe-fs/storage";
import { readBytes, type ByteSource, type CommandContext } from "safe-bash-contracts";
export interface DocumentBudget {
  readonly context: CommandContext;
  readonly documentCache?: PagedStorageCache;
  step(amount?: number): void;
  checkpoint(): void | Promise<void>;
}

/** Drain every admitted cleanup before reporting any resource failure. */
export async function closeDocumentResources(resources: readonly { close(): Promise<void> }[]): Promise<void> {
  const results = await Promise.allSettled(resources.map(resource => Promise.resolve().then(() => resource.close())));
  const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
  if (errors.length) throw new AggregateError(errors, "Document cleanup failed");
}

export interface DocumentLine { readonly start: number; readonly end: number; readonly hash: number }

/** Immutable byte document and fixed-width line index, both backed by caller storage. */
export class IndexedDocument {
  readonly data: PagedStorage;
  private readonly index: PagedStorage;
  private readonly blocks = new Map<number, DataView>();
  private readonly cache = new Map<number, DocumentLine>();
  // Bound retained comparison payloads to 64 KiB, plus 512 line records.
  private readonly comparisons = new Map<number, { line: DocumentLine; bytes: Uint8Array; release: (() => void) | undefined }>();
  size = 0;
  length = 0;
  binary = false;
  validUtf8 = true;
  private closing: Promise<void> | undefined;
  private loaded = false;

  constructor(readonly budget: DocumentBudget, pages?: number) {
    this.data = new PagedStorage(budget.context, pages, budget.documentCache);
    this.index = new PagedStorage(budget.context, pages, budget.documentCache);
    budget.context.registerCleanup?.(() => this.close());
  }

  async load(source: ByteSource, lineEndings: "lf" | "universal" = "lf"): Promise<void> {
    if (this.loaded) throw new Error("Document is already loaded");
    this.loaded = true;
    const scratchBytes = 12 * 1024;
    const release = this.budget.context.memoryBudget?.reserve(scratchBytes);
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      const records = new Uint8Array(scratchBytes);
      const view = new DataView(records.buffer);
      let used = 0, start = 0, hash = 2166136261;
      let carriageReturn = false;
      const record = (end: number) => {
        view.setFloat64(used, end, true);
        view.setUint32(used + 8, hash, true);
        used += 12;
        this.length++;
        start = end;
        hash = 2166136261;
        if (used === records.length) { used = 0; return this.index.append(records); }
      };
      for await (const bytes of readBytes(source, this.budget.context.signal)) {
        if (bytes.length === 0) {
          this.budget.step();
          const checkpoint = this.budget.checkpoint();
          if (checkpoint) await checkpoint;
        }
        for (let offset = 0; offset < bytes.length; offset += 16384) {
          const block = bytes.subarray(offset, offset + 16384);
          this.budget.step(block.length);
          await this.data.append(block);
          if (this.validUtf8) {
            try { decoder.decode(block, { stream: true }); }
            catch { this.validUtf8 = false; }
          }
          for (let i = 0; i < block.length; i++) {
            const byte = block[i]!;
            if (carriageReturn && byte !== 10) { const flush = record(this.size + i); if (flush) await flush; }
            carriageReturn = lineEndings === "universal" && byte === 13;
            this.binary ||= byte === 0;
            hash = Math.imul(hash ^ byte, 16777619) >>> 0;
            if (byte === 10) { const flush = record(this.size + i + 1); if (flush) await flush; }
          }
          this.size += block.length;
          const checkpoint = this.budget.checkpoint();
          if (checkpoint) await checkpoint;
        }
      }
      if (this.validUtf8) {
        try { decoder.decode(); } catch { this.validUtf8 = false; }
      }
      if (start < this.size) { const flush = record(this.size); if (flush) await flush; }
      if (used) await this.index.append(records.subarray(0, used));
    } finally { release?.(); }
  }

  async line(position: number): Promise<DocumentLine> {
    if (!Number.isSafeInteger(position) || position < 0 || position >= this.length) throw new RangeError("Invalid document line");
    // Reuse two 256-record windows across matrix rows. Explicit caller budgets
    // keep their existing admission path instead of retaining extra buffers.
    if (!this.budget.documentCache && !this.budget.context.memoryBudget) {
      const first = position - position % 256;
      const start = Math.max(0, first - 1);
      let view = this.blocks.get(first);
      if (!view) {
        const bytes = await this.index.read(8 + start * 12, (Math.min(first + 256, this.length) - start) * 12);
        view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (!this.closing) {
          if (this.blocks.size === 2) this.blocks.delete(this.blocks.keys().next().value!);
          this.blocks.set(first, view);
        }
      }
      const offset = (position - start) * 12;
      return { start: position === 0 ? 0 : view.getFloat64(offset - 12, true),
        end: view.getFloat64(offset, true), hash: view.getUint32(offset + 8, true) };
    }
    const cached = this.cache.get(position);
    if (cached) return cached;
    // Each start is the preceding line's end; read both records together.
    const bytes = await this.index.read(8 + Math.max(0, position - 1) * 12, position === 0 ? 12 : 24);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const line = { start: position === 0 ? 0 : view.getFloat64(0, true),
      end: view.getFloat64(bytes.length - 12, true), hash: view.getUint32(bytes.length - 4, true) };
    if (!this.budget.documentCache) {
      if (this.cache.size === 256) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(position, line);
    }
    return line;
  }

  async equal(position: number, other: IndexedDocument, otherPosition: number): Promise<boolean> {
    const cachedLeft = this.comparisons.get(position), cachedRight = other.comparisons.get(otherPosition);
    const left = cachedLeft?.line ?? await this.line(position), right = cachedRight?.line ?? await other.line(otherPosition);
    this.budget.step();
    if (left.end - left.start !== right.end - right.start || left.hash !== right.hash) return false;
    for (let offset = 0; offset < left.end - left.start; offset += 16384) {
      const count = Math.min(16384, left.end - left.start - offset);
      this.budget.step(count);
      const a = cachedLeft?.bytes ?? await this.data.read(8 + left.start + offset, count);
      const b = cachedRight?.bytes ?? await other.data.read(8 + right.start + offset, count);
      if (!cachedLeft && left.end - left.start <= 128) this.retainComparison(position, left, a);
      if (!cachedRight && right.end - right.start <= 128) other.retainComparison(otherPosition, right, b);
      for (let i = 0; i < count; i++) if (a[i] !== b[i]) return false;
      const checkpoint = this.budget.checkpoint();
      if (checkpoint) await checkpoint;
    }
    return true;
  }

  private retainComparison(position: number, line: DocumentLine, bytes: Uint8Array): void {
    if (this.budget.documentCache || this.closing) return;
    if (this.comparisons.has(position)) return;
    if (this.comparisons.size === 512) {
      const oldest = this.comparisons.keys().next().value!;
      const evicted = this.comparisons.get(oldest)!;
      this.comparisons.delete(oldest);
      evicted.release?.();
    }
    const release = this.budget.context.memoryBudget?.reserve(bytes.byteLength);
    this.comparisons.set(position, { line, bytes, release });
  }

  async *range(start: number, end: number): ByteSource {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > this.size) throw new RangeError("Invalid document range");
    for (let position = start; position < end; position += 16384) {
      const length = Math.min(16384, end - position);
      this.budget.step(length);
      const checkpoint = this.budget.checkpoint();
      if (checkpoint) await checkpoint;
      yield await this.data.read(8 + position, length);
    }
  }

  close(): Promise<void> {
    return this.closing ??= (async () => {
      this.blocks.clear();
      this.cache.clear();
      for (const entry of this.comparisons.values()) entry.release?.();
      this.comparisons.clear();
      await closeDocumentResources([this.data, this.index]);
    })();
  }
}
