import { IntegerTable } from "@poe-code/safe-fs/storage";
import type { PdfPixelStorage } from "../ast.js";
import type { PdfFontAllocationOptions } from "./memory.js";

const RECORD_BYTES = 24, RECORDS_PER_BLOCK = 64;

/** Width ranges retain declaration order in caller storage. Ordered ranges use
 * binary search; overlapping ranges retain the buffered last-match semantics. */
export class StoredFontWidths {
  readonly storedWidths = true;
  private readonly index: IntegerTable;
  private readonly cache = new Map<number, number | undefined>();
  private defaults: Readonly<Record<number, number>> | undefined;
  private count = 0;
  private block = -1;
  private ordered = true;
  private lastEnd = -Infinity;
  constructor(
    private readonly storage: PdfPixelStorage,
    private readonly options: Pick<PdfFontAllocationOptions, "onAllocation"> & {
      signal?: AbortSignal;
    } = {}
  ) {
    options.signal?.throwIfAborted();
    options.onAllocation?.(65536);
    const signal = options.signal;
    const pending: Array<{ at: number; length: number }> = [];
    async function initialize() {
      // IntegerTable reserves one node before its next I/O. The capability need
      // not initialize reserved ranges, so publish zeros before any node read.
      while (pending.length) {
        const { at, length } = pending.shift()!;
        signal?.throwIfAborted();
        await storage.write(at, new Uint8Array(length), signal ? { signal } : undefined);
        signal?.throwIfAborted();
      }
    }
    this.index = new IntegerTable(
      {
        allocate(n) {
          const at = storage.allocate(n);
          pending.push({ at, length: n });
          return at;
        },
        async read(at, n) {
          await initialize();
          signal?.throwIfAborted();
          const bytes = await storage.read(at, n, signal ? { signal } : undefined);
          signal?.throwIfAborted();
          return bytes.slice();
        },
        async write(at, bytes) {
          await initialize();
          signal?.throwIfAborted();
          await storage.write(at, bytes, signal ? { signal } : undefined);
          signal?.throwIfAborted();
        }
      }
    );
  }
  /** Resident results need no backing request, including cached missing widths. */
  get cached(): ReadonlyMap<number, number | undefined> {
    this.options.signal?.throwIfAborted();
    return this.cache;
  }
  /** Immutable bundled metrics remain shared; document declarations override them. */
  setDefaults(widths: Readonly<Record<number, number>>): void {
    this.options.signal?.throwIfAborted();
    this.defaults = widths;
    this.cache.clear();
  }
  async set(first: number, width: number, last = first): Promise<void> {
    const signal = this.options.signal;
    signal?.throwIfAborted();
    if (last < first) return;
    // Dense record numbers need one index entry per block, not per width.
    // Only the last block address is resident; old blocks remain caller-backed.
    const offset = this.count % RECORDS_PER_BLOCK;
    const block = offset ? this.block : this.storage.allocate(RECORD_BYTES * RECORDS_PER_BLOCK);
    const at = block + offset * RECORD_BYTES,
      bytes = new Uint8Array(RECORD_BYTES),
      view = new DataView(bytes.buffer);
    if (!Number.isSafeInteger(block) || block < 0 ||
        !Number.isSafeInteger(block + RECORD_BYTES * RECORDS_PER_BLOCK))
      throw new RangeError("Invalid font width allocation");
    view.setFloat64(0, first);
    view.setFloat64(8, last);
    view.setFloat64(16, width);
    await this.storage.write(at, bytes, signal ? { signal } : undefined);
    signal?.throwIfAborted();
    if (!offset) {
      await this.index.set(BigInt(this.count / RECORDS_PER_BLOCK), BigInt(block));
      signal?.throwIfAborted();
      this.block = block;
    }
    if (this.count && first <= this.lastEnd) this.ordered = false;
    this.lastEnd = last;
    this.count++;
    this.cache.clear();
  }
  async get(code: number): Promise<number | undefined> {
    const signal = this.options.signal;
    signal?.throwIfAborted();
    if (!Number.isFinite(code)) return undefined;
    if (this.cache.has(code)) return this.cache.get(code);
    let result: number | undefined, first = 0, last = this.count - 1;
    while (first <= last) {
      let middle = this.ordered ? Math.floor((first + last) / 2) : last;
      const blockIndex = Math.floor(middle / RECORDS_PER_BLOCK);
      const block = blockIndex === Math.floor((this.count - 1) / RECORDS_PER_BLOCK)
        ? this.block : await this.index.get(BigInt(blockIndex));
      signal?.throwIfAborted();
      if (block === undefined) throw new Error("Missing font width record");
      const start = Math.max(first, blockIndex * RECORDS_PER_BLOCK);
      const end = Math.min(last + 1, (blockIndex + 1) * RECORDS_PER_BLOCK);
      const length = (end - start) * RECORD_BYTES;
      const bytes = await this.storage.read(Number(block) + start % RECORDS_PER_BLOCK * RECORD_BYTES,
        length, signal ? { signal } : undefined);
      signal?.throwIfAborted();
      if (bytes.length !== length) throw new Error("Incomplete font width record");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      // Consume the borrowed block synchronously, before another backing read
      // or cooperative yield can recycle it. No persistent block cache is needed.
      if (this.ordered) {
        do {
          const at = (middle - start) * RECORD_BYTES;
          const low = view.getFloat64(at), high = view.getFloat64(at + 8);
          if (code < low) last = middle - 1;
          else if (code > high) first = middle + 1;
          else {
            result = Number.isInteger(code - low) ? view.getFloat64(at + 16) : undefined;
            first = last + 1;
          }
          middle = Math.floor((first + last) / 2);
        } while (first <= last && middle >= start && middle < end);
      } else {
        let found = false;
        for (let i = end - start - 1; i >= 0; i--) {
          const at = i * RECORD_BYTES, low = view.getFloat64(at), high = view.getFloat64(at + 8);
          if (code >= low && code <= high && Number.isInteger(code - low)) {
            result = view.getFloat64(at + 16); found = true; break;
          }
        }
        if (found) break;
        last = start - 1;
        if (start % 256 === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          signal?.throwIfAborted();
        }
      }
    }
    if (this.cache.size === 64) this.cache.delete(this.cache.keys().next().value!);
    result ??= this.defaults?.[code];
    this.cache.set(code, result);
    return result;
  }
  async has(code: number): Promise<boolean> {
    return (await this.get(code)) !== undefined;
  }
}
