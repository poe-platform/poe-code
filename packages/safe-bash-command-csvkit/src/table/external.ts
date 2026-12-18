import type { ReplayFile } from "./storage.js";
import { replaySize } from "./replay-size.js";

const encoder = new TextEncoder();
function serializeRow(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? { csvkitBigint: item.toString() } : item) + "\n";
}

export interface ReplayRows<T> { read(): AsyncIterable<T>; close(): Promise<void> }

/** At most one record plus a bounded I/O chunk is decoded at a time. */
export class RowFile<T> implements ReplayRows<T> {
  constructor(readonly file: ReplayFile, readonly release: () => Promise<void>, readonly storage: RowStorage) {}
  async write(value: T): Promise<void> {
    const text = await this.storage.serialize(value);
    await this.file.write(encoder.encode(text));
    this.storage.step();
  }
  async *read(): AsyncGenerator<T> {
    this.storage.retain(64);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let parts: string[] = [], length = 0;
    for await (const bytes of this.file.read()) {
      for (let offset = 0; offset < bytes.length; offset += 4096) {
        const end = Math.min(bytes.length, offset + 4096);
        // Decoder scratch, decoded UTF-16, and sliced fragments. The source
        // chunk belongs to ReplayFile; never decode an unbounded host chunk.
        this.storage.retain(64 + (end - offset) * 6);
        await this.storage.work(end - offset);
        const text = decoder.decode(bytes.subarray(offset, end), { stream: true });
        let start = 0;
        for (let index = 0; index < text.length; index++) {
          if (text.charCodeAt(index) !== 10) continue;
          this.storage.retain(32);
          parts.push(text.slice(start, index));
          length += index - start;
          this.storage.retain(64 + length * 2);
          await this.storage.work(length);
          const line = parts.join("");
          // Admit parsed containers/slots and string/BigInt scratch from the
          // lexical record before JSON.parse constructs any of those values.
          let quoted = false, escaped = false;
          for (let start = 0; start < line.length; start += 4096) {
            const end = Math.min(line.length, start + 4096);
            await this.storage.work((end - start) * 2);
            for (let index = start; index < end; index++) {
              const code = line.charCodeAt(index);
              if (quoted) {
                this.storage.retain(4);
                if (escaped) escaped = false;
                else if (code === 92) escaped = true;
                else if (code === 34) quoted = false;
              } else if (code === 34) {
                this.storage.retain(32); quoted = true;
              } else if (code === 91 || code === 123) this.storage.retain(96);
              else if (code === 44 || code === 58) this.storage.retain(64);
            }
          }
          parts = []; length = 0;
          yield JSON.parse(line, (_key, value: unknown) => value !== null && typeof value === "object" && "csvkitBigint" in value ? BigInt(String(value.csvkitBigint)) : value) as T;
          this.storage.step();
          start = index + 1;
        }
        if (start < text.length) {
          this.storage.retain(32);
          parts.push(text.slice(start));
          length += text.length - start;
        }
      }
    }
    this.storage.step();
    this.storage.retain(8);
    if (decoder.decode() || length) throw new Error("Incomplete replay record");
  }
  close(): Promise<void> { return this.release(); }
}

/** One cleanup registration, with only currently live files retained. */
export class RowStorage {
  readonly #files = new Set<ReplayFile>();
  readonly #pending = new Set<Promise<ReplayFile>>();
  #closing: Promise<void> | undefined;
  constructor(readonly create: () => Promise<ReplayFile>, readonly retain: (bytes: number) => void = () => {},
    readonly step: (units?: number) => void = () => {}, readonly checkpoint: () => Promise<void> = async () => {}) {}
  async work(units: number): Promise<void> {
    for (let remaining = units; remaining > 0; remaining -= 4096) {
      this.step(Math.min(remaining, 4096));
      await this.checkpoint();
    }
  }
  async serialize(value: unknown): Promise<string> {
    const size = await replaySize(value, this) + 1;
    // JSON text, newline concatenation, and worst-case UTF-8 encoding.
    this.retain(64 + size * 7);
    await this.work(size * 3);
    return serializeRow(value);
  }
  async file<T>(): Promise<RowFile<T>> {
    if (this.#closing) throw new Error("Row storage closed");
    const pending = this.create().then(file => { this.#files.add(file); return file; });
    this.#pending.add(pending);
    try {
      const file = await pending;
      if (this.#closing) throw new Error("Row storage closed");
      return new RowFile<T>(file, async () => { try { await file.close(); } finally { this.#files.delete(file); } }, this);
    } finally { this.#pending.delete(pending); }
  }
  close = (): Promise<void> => this.#closing ??= (async () => {
    await Promise.allSettled([...this.#pending]);
    const results = await Promise.allSettled([...this.#files].map(file => file.close()));
    this.#files.clear();
    const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, "row storage cleanup failed");
  })();
}

/** Balanced two-way merge tapes keep run metadata constant, even for huge inputs.
 * Initial runs retain at most runBytes plus one indivisible record. */
export async function externalSort<T>(storage: RowStorage, rows: AsyncIterable<T>, compare: (a: T, b: T) => number,
  step: (units?: number) => void, runBytes = 256 * 1024): Promise<ReplayRows<T>> {
  type Frame = [] | [T];
  let pending = "", pendingTarget: RowFile<Frame> | undefined;
  const flushWrites = async (): Promise<void> => {
    if (!pending) return;
    const text = pending;
    pending = "";
    storage.retain(text.length * 3);
    await storage.work(text.length);
    await pendingTarget!.file.write(encoder.encode(text));
    storage.step();
  };
  const write = async (target: RowFile<Frame>, frame: Frame): Promise<void> => {
    const text = await storage.serialize(frame);
    if (target !== pendingTarget || pending.length + text.length > 4096) await flushWrites();
    if (text.length > 4096) { await target.file.write(encoder.encode(text)); storage.step(); return; }
    storage.retain((pending.length + text.length) * 2);
    await storage.work(pending.length + text.length);
    pendingTarget = target;
    pending += text;
    // A run boundary also precedes every seal, readback and tape close.
    if (!frame.length) await flushWrites();
  };
  let tapes = [await storage.file<Frame>(), await storage.file<Frame>()];
  let runs = 0;
  let block: T[] = [];
  let bytes = 0;
  const flush = async (): Promise<void> => {
    if (!block.length) return;
    block.sort(compare);
    const target = tapes[runs++ % 2]!;
    for (const row of block) { step(); await write(target, [row]); }
    await write(target, []);
    block = []; bytes = 0;
  };
  for await (const row of rows) {
    step();
    const size = (await replaySize(row, storage, step)) * 2 + 128;
    if (bytes + size > runBytes) await flush();
    block.push(row); bytes += size;
  }
  await flush();
  for (const tape of tapes) await tape.file.seal();
  while (runs > 1) {
    const output = [await storage.file<Frame>(), await storage.file<Frame>()];
    const left = tapes[0]!.read()[Symbol.asyncIterator]();
    const right = tapes[1]!.read()[Symbol.asyncIterator]();
    let merged = 0;
    try {
      for (let run = 0; run < runs; run += 2) {
        const target = output[merged++ % 2]!;
        let a = await left.next(), b = await right.next();
        while (!a.done && a.value.length || !b.done && b.value.length) {
          step();
          if (b.done || !b.value.length || !a.done && a.value.length && compare(a.value[0], b.value[0]) <= 0) {
            await write(target, a.value!); a = await left.next();
          } else { await write(target, b.value); b = await right.next(); }
        }
        await write(target, []);
      }
    } finally { await left.return?.(undefined); await right.return?.(undefined); }
    for (const tape of output) await tape.file.seal();
    for (const tape of tapes) await tape.close();
    tapes = output; runs = merged;
  }
  await tapes[1]!.close();
  const result = tapes[0]!;
  return { async *read() { for await (const frame of result.read()) if (frame.length) yield frame[0]; }, close: () => result.close() };
}
