import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { cosString, type PdfPixelStorage } from "../ast.js";
import { appendStoredRecord, readStoredItems } from "../content/stored-record.js";
import { PdfError } from "../errors.js";
import { PdfMemoryArena } from "../memory-budget.js";
import type { PdfIndexStorage } from "./object-index.js";
import { serializeCosNodeBytes } from "./writer.js";

/** Caller-backed UTF-16 text with fixed caches and stable numeric identities.
 * Failed appends remain unreachable; close releases all text and index backing. */
export class PdfTextStore {
  private readonly memory: PdfMemoryArena;
  private scratchAdmitted = false;
  private readonly backing: PagedStorage;
  private readonly retained: PdfPixelStorage;
  private readonly index: IntegerTable;
  private readonly chunkIndex: IntegerTable;
  private nextChunk = 0;
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private count = 0;
  private work = 0;
  private pending: Promise<unknown> = Promise.resolve();
  private closing: Promise<void> | undefined;
  constructor(storage: PdfIndexStorage, options: { readonly signal?: AbortSignal; readonly maxStagingBytes?: number } = {}) {
    this.memory = new PdfMemoryArena(storage.memoryBudget);
    const maximum = options.maxStagingBytes ?? Infinity;
    if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid PDF text staging limit");
    this.signal = options.signal ? AbortSignal.any([options.signal, this.controller.signal]) : this.controller.signal;
    this.backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal: this.signal });
    let allocated = 0;
    this.retained = { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget, retainMemory: (bytes: number) => this.memory.retain(bytes) } : {}), allocate: length => {
      if (!Number.isSafeInteger(length) || length < 0 || length > Math.min(maximum, Number.MAX_SAFE_INTEGER) - allocated) throw new PdfError("E_LIMIT", "PDF text staging byte limit exceeded");
      const position = this.backing.allocate(length); allocated += length; return position;
    }, read: this.backing.read.bind(this.backing), write: this.backing.write.bind(this.backing) };
    this.index = new IntegerTable(this.retained); this.chunkIndex = new IntegerTable(this.retained);
  }
  private async checkpoint() {
    this.signal.throwIfAborted();
    if (!this.scratchAdmitted) { this.memory.retain(32768); this.scratchAdmitted = true; }
    if (++this.work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    this.signal.throwIfAborted();
  }
  append(input: string | AsyncIterable<string>): Promise<number> {
    const operation = this.pending.then(async () => {
      await this.checkpoint(); let first = -1, last = -1, count = 0, utf16 = false;
      const chunks = typeof input === "string" ? [input] : input;
      let buffered = "";
      const flush = async () => {
        if (!buffered) return;
        utf16 ||= cosString(buffered).format === "hex";
        const position = await appendStoredRecord(this.retained, buffered, last, this.signal);
        const chunk = this.nextChunk; await this.chunkIndex.set(BigInt(chunk), BigInt(position)); this.nextChunk++;
        if (first === -1) first = chunk;
        last = position; count++; buffered = "";
      };
      for await (const text of chunks) {
        await this.checkpoint();
        for (let at = 0; at < text.length;) {
          await this.checkpoint(); const length = Math.min(2048 - buffered.length, text.length - at);
          buffered += text.slice(at, at + length); at += length;
          if (buffered.length === 2048) await flush();
        }
      }
      await flush();
      const id = this.count;
      await this.index.set(BigInt(id) * 3n, BigInt(first + 1));
      await this.index.set(BigInt(id) * 3n + 1n, BigInt(count));
      await this.index.set(BigInt(id) * 3n + 2n, utf16 ? 1n : 0n);
      this.signal.throwIfAborted(); this.count++; return id;
    });
    this.pending = operation.catch(() => {}); return operation;
  }
  private async identity(id: number) {
    await this.checkpoint();
    if (!Number.isSafeInteger(id) || id < 0 || id >= this.count) throw new RangeError("Unknown PDF text identity");
    return BigInt(id) * 3n;
  }
  async *text(id: number, start = 0): AsyncGenerator<string, void, void> {
    const key = await this.identity(id), first = Number(await this.index.get(key)) - 1, count = Number(await this.index.get(key + 1n));
    if (!Number.isSafeInteger(start) || start < 0) throw new RangeError("Invalid PDF text offset");
    const chunk = Math.floor(start / 2048); if (chunk >= count) return;
    const position = await this.chunkIndex.get(BigInt(first + chunk));
    if (position === undefined) throw new PdfError("E_PARSE", "Missing PDF text chunk");
    let high = "", skip = start % 2048;
    for await (const stored of readStoredItems<string>({ storage: this.retained, position: Number(position), length: count - chunk }, this.signal)) {
      const part = stored.slice(skip); skip = 0;
      await this.checkpoint(); let text = high + part; high = "";
      const last = text.charCodeAt(text.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) { high = text.slice(-1); text = text.slice(0, -1); }
      if (text) yield text;
    }
    if (high) yield high;
  }
  /** Same encoding and bytes as cosString(), including its literal escaping. */
  async *serialized(id: number): AsyncGenerator<Uint8Array, void, void> {
    const key = await this.identity(id), utf16 = (await this.index.get(key + 2n)) === 1n, encoder = new TextEncoder();
    yield encoder.encode(utf16 ? "<FEFF" : "(");
    for await (const text of this.text(id)) {
      if (utf16) {
        let hex = ""; for (let at = 0; at < text.length; at++) hex += text.charCodeAt(at).toString(16).padStart(4, "0").toUpperCase();
        yield encoder.encode(hex);
      } else { const bytes = serializeCosNodeBytes(cosString(text)); yield bytes.subarray(1, bytes.length - 1); }
    }
    yield encoder.encode(utf16 ? ">" : ")");
  }
  close(): Promise<void> {
    if (!this.closing) {
      this.controller.abort(new PdfError("E_CAPABILITY", "PDF text store is closed"));
      this.closing = this.pending.then(() => this.backing.close()).finally(() => this.memory.close());
    }
    return this.closing;
  }
}
