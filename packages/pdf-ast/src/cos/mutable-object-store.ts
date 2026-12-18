import type { ValueArrayStorage } from "./value-parser.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { cosRef, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { PdfError } from "../errors.js";
import { PdfMemoryArena } from "../memory-budget.js";
import type { PdfIndexStorage } from "./object-index.js";
import { type PdfSerializedOutputObject, type PdfRetainedOutputObject } from "./retained-writer.js";
import { parseCosRangeValue, type ParseCosRangeOptions } from "./range-parser.js";
import { serializeRetainedCosNodeChunks } from "./retained-node-writer.js";

// Outside the safe integer range used by backing offsets; valid in IntegerTable.
const DELETED_OBJECT = 0xfffffffffffffffen;

export interface PdfMutableObjectStoreOptions extends Pick<ParseCosRangeOptions, "maxNodes" | "maxTokenBytes" | "maxRecursionDepth" | "signal"> {
  readonly maxObjects?: number;
  /** Append-only backing, including superseded values and index nodes. */
  readonly maxStagingBytes?: number;
}
function maximum(value: number | undefined): number {
  if (value === undefined || value === Infinity) return Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid mutable PDF storage limit");
  return value;
}

// The general parser records input syntax in encoding, while the writer uses
// format. Stored values must replay the syntax we chose when accepting them.
export function restoreStringFormats(value: PdfCosNode): PdfCosNode {
  if (value.kind === "string") return { ...value, format: value.encoding ?? "literal" };
  if (value.kind === "array") for (let i = 0; i < value.items.length; i++) value.items[i] = restoreStringFormats(value.items[i]!);
  if (value.kind === "dict") for (let i = 0; i < value.entries.length; i++) { const entry = value.entries[i]!; value.entries[i] = { ...entry, value: restoreStringFormats(entry.value) }; }
  return value;
}

/** Mutable COS ownership with fixed caches and caller-backed payloads/indexes.
 * Replacements commit their index pointer only after all bytes are accepted.
 * Existing snapshots remain readable until close; obsolete bytes are reclaimed
 * when the store closes. Structural values are admitted by parser limits. */
export class PdfMutableObjectStore {
  private readonly memory: PdfMemoryArena;
  private scratchAdmitted = false;
  // Only descriptors stay resident; projected syntax uses the same admitted,
  // append-only backing as object snapshots. Never cache editable ASTs.
  private readonly projections = new Map<number, { snapshot: number; keys: readonly string[]; position: number }>();
  private readonly receipts = new WeakMap<object, number>();
  private readonly backing: PagedStorage;
  private readonly index: IntegerTable;
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly maxObjects: number;
  private readonly maxBytes: number;
  private reserved = 0;
  private highest = 0;
  private pending: Promise<unknown> = Promise.resolve();
  private closing: Promise<void> | undefined;
  constructor(storage: PdfIndexStorage, private readonly options: PdfMutableObjectStoreOptions = {}) {
    this.memory = new PdfMemoryArena(storage.memoryBudget);
    this.maxObjects = maximum(options.maxObjects); this.maxBytes = maximum(options.maxStagingBytes);
    this.signal = options.signal ? AbortSignal.any([options.signal, this.controller.signal]) : this.controller.signal;
    this.backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal: this.signal });
    this.index = new IntegerTable({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget, retainMemory: (bytes: number) => this.memory.retain(bytes) } : {}), allocate: length => this.reserve(length), read: this.backing.read.bind(this.backing), write: this.backing.write.bind(this.backing) });
  }
  private reserve(length: number): number {
    this.signal.throwIfAborted();
    if (!Number.isSafeInteger(length) || length < 0 || length > this.maxBytes - this.reserved) throw new PdfError("E_LIMIT", "PDF mutable backing byte limit exceeded");
    const position = this.backing.allocate(length); this.reserved += length; return position;
  }
  private operation<T>(work: () => Promise<T>): Promise<T> {
    const task = this.pending.then(() => {
      this.signal.throwIfAborted();
      if (!this.scratchAdmitted) { this.memory.retain(32768); this.scratchAdmitted = true; }
      return work();
    });
    this.pending = task.catch(() => {}); return task;
  }
  allocate(value: PdfCosNode = { kind: "null" }): Promise<PdfCosRef> {
    return this.operation(async () => { const number = this.highest + 1; await this.save({ objectNumber: number, generationNumber: 0, value }); return cosRef(number); });
  }
  set(object: PdfRetainedOutputObject): Promise<void> { return this.operation(() => this.save(object)); }
  /** Remove an identity without parsing or copying its payload. Existing read
   * snapshots remain valid until close; fresh traversals omit deleted objects.
   * Allocated identities are never reused automatically. */
  delete(number: number): Promise<boolean> {
    return this.operation(async () => {
      if (!Number.isSafeInteger(number) || number < 1) throw new RangeError("Invalid PDF object number");
      const position = await this.index.get(BigInt(number));
      if (position === undefined || position === DELETED_OBJECT) return false;
      this.signal.throwIfAborted();
      await this.index.set(BigInt(number), DELETED_OBJECT);
      return true;
    });
  }
  /** Accept caller-serialized COS syntax without materializing a value tree.
   * With stream, body is the dictionary, including the correct /Length and
   * encoding entries; stream contains the encoded bytes. The caller owns syntax
   * validity, as with PdfSerializedOutputObject. Both inputs are admitted before
   * consumption and the replacement is published only after both finish.
   * An unknown body length is measured while appending admitted chunks. */
  setSerializedValue(object: Pick<PdfRetainedOutputObject, "objectNumber" | "generationNumber" | "stream"> & { body: { length?: number; chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array> } }): Promise<void> {
    return this.operation(async () => {
      const number = object.objectNumber, generation = object.generationNumber, length = object.body.length, streamLength = object.stream?.length ?? 0;
      if (!Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(generation) || generation < 0 || generation > 65535) throw new RangeError("Invalid PDF object identity");
      if (number > this.maxObjects) throw new PdfError("E_LIMIT", "PDF mutable object limit exceeded");
      if (length !== undefined && (!Number.isSafeInteger(length) || length < 0)) throw new RangeError("Invalid serialized PDF value length");
      if (!Number.isSafeInteger(streamLength) || streamLength < 0) throw new RangeError("Invalid PDF stream length");
      const available = this.maxBytes - this.reserved;
      if (available < 64 || (length ?? 0) > available - 64 || streamLength > available - 64 - (length ?? 0)) throw new PdfError("E_LIMIT", "PDF mutable backing byte limit exceeded");
      const recordAt = this.reserve(64), valueAt = this.reserve(length ?? 0);
      let streamAt = length === undefined ? 0 : this.reserve(streamLength);
      const copy = async (input: typeof object.body, position: number, label: string) => {
        const buffer = new Uint8Array(Math.min(16384, input.length ?? 16384)); let written = 0, consumed = 0, buffered = 0, work = 0, turns = 0;
        for await (const bytes of input.chunks) {
          this.signal.throwIfAborted();
          if (input.length === undefined) {
            if (bytes.length > this.maxBytes - this.reserved - buffered - streamLength) throw new PdfError("E_LIMIT", "PDF mutable backing byte limit exceeded");
          } else if (bytes.length > input.length - consumed) throw new PdfError("E_PARSE", `Excess ${label} bytes`);
          for (let at = 0; at < bytes.length;) {
            const take = Math.min(buffer.length - buffered, bytes.length - at);
            buffer.set(bytes.subarray(at, at + take), buffered); buffered += take; at += take;
            if (buffered === buffer.length) {
              await this.backing.write(input.length === undefined ? this.reserve(buffered) : position + written, buffer); written += buffered; buffered = 0;
              if (++work % 64 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); this.signal.throwIfAborted(); }
            }
          }
          consumed += bytes.length;
          if (++turns % 1024 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); this.signal.throwIfAborted(); }
        }
        if (input.length !== undefined && consumed !== input.length) throw new PdfError("E_PARSE", `Incomplete ${label} bytes`);
        if (buffered) await this.backing.write(input.length === undefined ? this.reserve(buffered) : position + written, buffer.subarray(0, buffered));
        return consumed;
      };
      const valueLength = await copy(object.body, valueAt, "serialized PDF value");
      if (length === undefined) streamAt = this.reserve(streamLength);
      if (object.stream) await copy(object.stream, streamAt, "mutable PDF stream");
      const record = new Uint8Array(64), view = new DataView(record.buffer);
      [generation, valueAt, valueLength, streamAt, streamLength, object.stream ? object.stream.decoded ? 2 : 1 : 0, valueAt, valueLength].forEach((value, i) => view.setFloat64(i * 8, value));
      await this.backing.write(recordAt, record); this.signal.throwIfAborted();
      await this.index.set(BigInt(number), BigInt(recordAt)); this.highest = Math.max(this.highest, number);
    });
  }
  private async save(object: PdfRetainedOutputObject): Promise<void> {
    const number = object.objectNumber, generation = object.generationNumber;
    if (!Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(generation) || generation < 0 || generation > 65535) throw new RangeError("Invalid PDF object identity");
    if (number > this.maxObjects) throw new PdfError("E_LIMIT", "PDF mutable object limit exceeded");
    if (object.value.kind === "stream" || (object.stream && object.value.kind !== "dict")) throw new PdfError("E_CAPABILITY", "Mutable PDF streams require a dictionary and chunk source");
    const length = object.stream?.length ?? 0;
    if (!Number.isSafeInteger(length) || length < 0) throw new RangeError("Invalid PDF stream length");
    // Admit the declared payload before traversing or consuming it.
    if (length + 64 > this.maxBytes - this.reserved) throw new PdfError("E_LIMIT", "PDF mutable backing byte limit exceeded");
    const recordAt = this.reserve(64), valueAt = this.reserve(0); let valueLength = 0, work = 0;
    for await (const bytes of serializeRetainedCosNodeChunks(object.value, { chunkBytes: 16384, maxOutputBytes: this.maxBytes - this.reserved - length, maxRecursionDepth: this.options.maxRecursionDepth ?? Infinity, signal: this.signal })) {
      const at = this.reserve(bytes.length); await this.backing.write(at, bytes); valueLength += bytes.length;
      if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    const streamAt = this.reserve(length); let written = 0;
    if (object.stream) for await (const bytes of object.stream.chunks) {
      this.signal.throwIfAborted(); if (bytes.length > length - written) throw new PdfError("E_PARSE", "Excess mutable PDF stream bytes");
      for (let at = 0; at < bytes.length; at += 16384) {
        await this.backing.write(streamAt + written + at, bytes.subarray(at, at + 16384));
        if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      written += bytes.length;
    }
    if (written !== length) throw new PdfError("E_PARSE", "Incomplete mutable PDF stream bytes");
    let outputValueAt = valueAt, outputValueLength = valueLength;
    if (object.stream) {
      outputValueAt = this.reserve(0); outputValueLength = 0;
      for await (const bytes of serializeRetainedCosNodeChunks(object.value, { streamLength: length, chunkBytes: 16384, maxOutputBytes: this.maxBytes - this.reserved, maxRecursionDepth: this.options.maxRecursionDepth ?? Infinity, signal: this.signal })) {
        await this.backing.write(this.reserve(bytes.length), bytes); outputValueLength += bytes.length;
        if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
    const record = new Uint8Array(64), view = new DataView(record.buffer);
    [generation, valueAt, valueLength, streamAt, length, object.stream ? object.stream.decoded ? 2 : 1 : 0, outputValueAt, outputValueLength].forEach((value, i) => view.setFloat64(i * 8, value));
    await this.backing.write(recordAt, record); this.signal.throwIfAborted();
    await this.index.set(BigInt(number), BigInt(recordAt)); this.highest = Math.max(this.highest, number);
  }
  /** Select top-level dictionary fields without repeatedly parsing unrelated
   * children. A bounded LRU reuses serialized projections of current snapshots;
   * each returned AST is still fresh and admitted for the store's lifetime. */
  get(number: number, arrays: ValueArrayStorage = {}, dictionaryKeys?: readonly string[]): Promise<PdfRetainedOutputObject | undefined> {
    return this.operation(async () => {
      if (!Number.isSafeInteger(number) || number < 1) throw new RangeError("Invalid PDF object number");
      const at = await this.index.get(BigInt(number));
      if (at === undefined || at === DELETED_OBJECT) return undefined;
      if (!dictionaryKeys) return this.load(number, Number(at), arrays);
      const cached = this.projections.get(number);
      if (cached?.snapshot === Number(at) && cached.keys.length === dictionaryKeys.length && dictionaryKeys.every((key, i) => key === cached.keys[i])) {
        this.projections.delete(number); this.projections.set(number, cached);
        return this.load(number, cached.position, arrays);
      }
      const object = await this.load(number, Number(at));
      if (object.value.kind !== "dict" || object.stream) return object;
      this.memory.retain(256 + dictionaryKeys.reduce((bytes, key) => bytes + 8 + key.length * 2, 0) + object.value.entries.length * 8);
      const value = { ...object.value, entries: object.value.entries.filter(entry => dictionaryKeys.includes(entry.key.decoded)) };
      const position = this.reserve(64), valueAt = this.reserve(0); let length = 0;
      for await (const bytes of serializeRetainedCosNodeChunks(value, { chunkBytes: 16384, maxOutputBytes: this.maxBytes - this.reserved,
        maxRecursionDepth: this.options.maxRecursionDepth ?? Infinity, signal: this.signal })) {
        await this.backing.write(this.reserve(bytes.length), bytes); length += bytes.length;
      }
      const record = new Uint8Array(64), view = new DataView(record.buffer);
      [object.generationNumber, valueAt, length, 0, 0, 0, valueAt, length].forEach((value, i) => view.setFloat64(i * 8, value));
      await this.backing.write(position, record); this.signal.throwIfAborted();
      this.projections.delete(number);
      if (this.projections.size === 16) this.projections.delete(this.projections.keys().next().value!);
      this.projections.set(number, { snapshot: Number(at), keys: [...dictionaryKeys], position });
      return this.load(number, position, arrays);
    });
  }
  private async load(number: number, at: number, arrays: ValueArrayStorage = {}): Promise<PdfRetainedOutputObject> {
    const bytes = await this.backing.read(at, 64), record = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const generation = record.getFloat64(0), valueAt = record.getFloat64(8), valueLength = record.getFloat64(16), streamAt = record.getFloat64(24), length = record.getFloat64(32), hasStream = record.getFloat64(40);
    const backing = this.backing, signal = this.signal;
    const source = { size: valueLength, chunkBytes: 16384, retainMemory: (bytes: number) => this.memory.retain(bytes), releaseMemory: (bytes: number) => this.memory.release(bytes), read: async (position: number, count: number, callerSignal?: AbortSignal) => {
      signal.throwIfAborted(); callerSignal?.throwIfAborted(); return backing.read(valueAt + position, Math.min(count, valueLength - position));
    } };
    const parsed = await parseCosRangeValue(source, 0, { ...arrays, ...this.options, signal });
    if (!parsed.value) throw new PdfError("E_PARSE", "Missing mutable PDF value");
    const object = { objectNumber: number, generationNumber: generation, value: restoreStringFormats(parsed.value) };
    const stream = hasStream ? this.streamSnapshot(at, streamAt, length, hasStream) : undefined;
    return stream ? { ...object, stream } : object;
  }
  /** Borrow encoded stream bytes without parsing the object's dictionary. */
  getStream(number: number): Promise<PdfRetainedOutputObject["stream"]> {
    return this.operation(async () => {
      if (!Number.isSafeInteger(number) || number < 1) throw new RangeError("Invalid PDF object number");
      const at = await this.index.get(BigInt(number));
      if (at === undefined || at === DELETED_OBJECT) return undefined;
      const bytes = await this.backing.read(Number(at), 64), record = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const flag = record.getFloat64(40);
      return flag ? this.streamSnapshot(Number(at), record.getFloat64(24), record.getFloat64(32), flag) : undefined;
    });
  }
  private streamSnapshot(at: number, streamAt: number, length: number, flag: number): NonNullable<PdfRetainedOutputObject["stream"]> {
    const backing = this.backing, signal = this.signal;
    async function* chunks() {
      for (let offset = 0; offset < length; offset += 16384) {
        if (offset > 0 && offset % (16384 * 64) === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted(); yield await backing.read(streamAt + offset, Math.min(16384, length - offset));
      }
    }
    const stream = { length, chunks: { [Symbol.asyncIterator]: chunks }, decoded: flag === 2 };
    this.receipts.set(stream, at);
    return stream;
  }
  /** Remember successful decoding only while this stream snapshot is current. */
  markDecoded(object: PdfRetainedOutputObject): Promise<void> {
    return this.operation(async () => {
      const at = object.stream && this.receipts.get(object.stream); if (at === undefined) return;
      if (await this.index.get(BigInt(object.objectNumber)) !== BigInt(at)) return;
      const flag = new Uint8Array(8); new DataView(flag.buffer).setFloat64(0, 2);
      await this.backing.write(at + 40, flag);
    });
  }
  /** Enumerate live identities without parsing values or reading payloads. */
  async *identities(): AsyncGenerator<{ objectNumber: number; generationNumber: number }, void, void> {
    await this.pending; this.signal.throwIfAborted();
    let work = 0, yieldedAt = performance.now();
    for await (const [number, position] of this.index.entries()) {
      if (++work % 64 === 0 && (position === DELETED_OBJECT || work % 512 === 0 || performance.now() - yieldedAt >= 8)) { await new Promise<void>(resolve => setTimeout(resolve, 0)); yieldedAt = performance.now(); }
      this.signal.throwIfAborted();
      if (position === DELETED_OBJECT) continue;
      const bytes = await this.backing.read(Number(position), 8);
      yield { objectNumber: Number(number), generationNumber: new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getFloat64(0) };
    }
  }
  async *objects(): AsyncGenerator<PdfRetainedOutputObject, void, void> {
    await this.pending; this.signal.throwIfAborted();
    let work = 0, yieldedAt = performance.now();
    for await (const [number, position] of this.index.entries()) {
      if (++work % 64 === 0 && (position === DELETED_OBJECT || work % 512 === 0 || performance.now() - yieldedAt >= 8)) { await new Promise<void>(resolve => setTimeout(resolve, 0)); yieldedAt = performance.now(); }
      this.signal.throwIfAborted();
      if (position !== DELETED_OBJECT) yield await this.load(Number(number), Number(position));
    }
  }
  /** Replay owned serialization directly, without parsing value trees. Returned
   * bodies borrow this store and retain their snapshot across replacements. */
  async *outputObjects(): AsyncGenerator<PdfSerializedOutputObject, void, void> {
    await this.pending; this.signal.throwIfAborted();
    const backing = this.backing, signal = this.signal;
    async function* range(at: number, length: number) {
      for (let offset = 0, work = 0; offset < length; offset += 16384) {
        if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted(); yield await backing.read(at + offset, Math.min(16384, length - offset));
      }
    }
    let work = 0, yieldedAt = performance.now();
    for await (const [number, position] of this.index.entries()) {
      if (++work % 64 === 0 && (position === DELETED_OBJECT || work % 512 === 0 || performance.now() - yieldedAt >= 8)) { await new Promise<void>(resolve => setTimeout(resolve, 0)); yieldedAt = performance.now(); }
      this.signal.throwIfAborted();
      if (position === DELETED_OBJECT) continue;
      const bytes = await backing.read(Number(position), 64), record = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const generation = record.getFloat64(0), streamAt = record.getFloat64(24), streamLength = record.getFloat64(32), hasStream = record.getFloat64(40);
      const valueAt = record.getFloat64(48), valueLength = record.getFloat64(56);
      async function* chunks() {
        yield* range(valueAt, valueLength);
        if (hasStream) {
          yield new TextEncoder().encode("\nstream\n"); yield* range(streamAt, streamLength); yield new TextEncoder().encode("\nendstream");
        }
      }
      yield { objectNumber: Number(number), generationNumber: generation, body: { length: valueLength + (hasStream ? streamLength + 18 : 0), chunks: chunks() } };
    }
  }
  close(): Promise<void> {
    this.controller.abort(new PdfError("E_CANCELLED", "Mutable PDF store closed"));
    return this.closing ??= (async () => { try { await this.pending; await this.backing.close(); } finally { this.projections.clear(); this.memory.close(); } })();
  }
}
