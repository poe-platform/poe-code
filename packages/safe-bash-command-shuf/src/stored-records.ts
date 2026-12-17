import type { ByteSink, ByteSource, CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { Diagnostic } from "./args.js";
import { IntegerTable, ShufStorage } from "./storage.js";
import type { ShufLimits } from "./options.js";

export const packedStorageBytes = 8 * 1024 * 1024;

export interface StoredRecord { readonly position: number; readonly length: number }

export class RecordTable {
  length = 0;
  private readonly index: IntegerTable;
  private packed: { bytes: Uint8Array; ends: Uint32Array } | undefined;
  private releasePacked: (() => void) | undefined;
  memoryBytes = 0;
  constructor(private readonly storage: ShufStorage) { this.index = new IntegerTable(storage); }

  /** File size is only an allocation hint. Replay all consumed bytes if either
   * bounded buffer fills; stdin and large files retain the paged path. */
  async read(input: AsyncGenerator<Uint8Array>, delimiter: number, limits: ShufLimits,
    signal: AbortSignal, inputSize: number, memoryBudget: CommandContext["memoryBudget"]): Promise<void> {
    let source: ByteSource = input;
    let release: (() => void) | undefined;
    try {
      if (inputSize <= Math.min(packedStorageBytes - 9, limits.maxInputBytes)) {
        const capacity = Math.min(inputSize + 1, Math.floor((packedStorageBytes - inputSize - 1) / 8), limits.maxSampleSize);
        const memoryBytes = inputSize + 1 + capacity * 4;
        release = memoryBudget?.reserve(memoryBytes);
        const bytes = new Uint8Array(inputSize + 1);
        const ends = new Uint32Array(capacity);
        let used = 0;
        while (true) {
          const next = await input.next();
          signal.throwIfAborted();
          if (next.done) {
            if (used && bytes[used - 1] !== delimiter) bytes[used++] = delimiter;
            if (used > limits.maxInputBytes) throw new Diagnostic("shuf: maxInputBytes limit exceeded\n");
            let count = 0;
            for (let offset = 0; offset < used;) {
              const end = bytes.indexOf(delimiter, offset) + 1;
              if (count >= limits.maxSampleSize) throw new Diagnostic("shuf: maxSampleSize limit exceeded\n");
              if (count === ends.length) break;
              ends[count++] = end;
              offset = end;
              if (count % 1024 === 0) await yieldTurn(signal);
            }
            if (!used || ends[count - 1] === used) {
              this.packed = { bytes, ends };
              this.length = count;
              this.memoryBytes = memoryBytes;
              this.releasePacked = release;
              release = undefined;
              return;
            }
            source = (async function* () { yield bytes.subarray(0, used); })();
            break;
          }
          if (used + next.value.length > limits.maxInputBytes) throw new Diagnostic("shuf: maxInputBytes limit exceeded\n");
          if (used + next.value.length > inputSize) {
            source = (async function* () {
              yield bytes.subarray(0, used);
              yield next.value;
              yield* input;
            })();
            break;
          }
          bytes.set(next.value, used);
          used += next.value.length;
          await yieldTurn(signal);
        }
      }
      let totalBytes = 0;
      for await (const record of storedRecords(source, delimiter, limits.maxInputBytes, signal, this.storage)) {
        totalBytes += record.length;
        if (totalBytes > limits.maxInputBytes) throw new Diagnostic("shuf: maxInputBytes limit exceeded\n");
        if (this.length >= limits.maxSampleSize) throw new Diagnostic("shuf: maxSampleSize limit exceeded\n");
        await this.push(record);
      }
    } finally { release?.(); }
  }

  close(): void {
    this.packed = undefined;
    this.releasePacked?.();
    this.releasePacked = undefined;
    this.memoryBytes = 0;
  }

  async push(record: StoredRecord): Promise<void> {
    await this.set(this.length, record);
    this.length++;
  }

  async set(index: number, record: StoredRecord): Promise<void> {
    const bytes = new Uint8Array(16);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(0, BigInt(record.position), true);
    view.setBigUint64(8, BigInt(record.length), true);
    const position = await this.index.get(BigInt(index));
    if (position === undefined) {
      await this.index.set(BigInt(index), BigInt(await this.storage.append(bytes)));
    } else await this.storage.write(Number(position), bytes);
  }

  async get(index: number): Promise<StoredRecord> {
    const position = await this.index.get(BigInt(index));
    if (position === undefined) throw new RangeError("Missing shuf record");
    const bytes = await this.storage.read(Number(position), 16);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { position: Number(view.getBigUint64(0, true)), length: Number(view.getBigUint64(8, true)) };
  }

  async output(index: number, sink: ByteSink): Promise<void> {
    if (this.packed) {
      const start = index === 0 ? 0 : this.packed.ends[index - 1]!;
      const end = this.packed.ends[index]!;
      for (let offset = start; offset < end; offset += 16384) {
        await sink.write(this.packed.bytes.subarray(offset, Math.min(offset + 16384, end)));
      }
      return;
    }
    const record = await this.get(index);
    for (let offset = 0; offset < record.length; offset += 16384) {
      await sink.write(await this.storage.read(record.position + offset, Math.min(16384, record.length - offset)));
    }
  }
}

/** Store record pieces as they arrive; even an unterminated record can exceed RAM. */
export async function* storedRecords(source: ByteSource, delimiter: number, limit: number, signal: AbortSignal, storage: ShufStorage): AsyncGenerator<StoredRecord> {
  let position = 0;
  let length = 0;
  let scanned = 0;
  for await (const chunk of source) {
    for (let offset = 0; offset < chunk.length;) {
      signal.throwIfAborted();
      const partEnd = Math.min(chunk.length, offset + 16384);
      const relative = chunk.subarray(offset, partEnd).indexOf(delimiter);
      const boundary = relative < 0 ? -1 : offset + relative;
      const end = boundary < 0 ? partEnd : boundary + 1;
      if (length + end - offset > limit) throw new Diagnostic("shuf: maxInputBytes limit exceeded\n");
      const next = await storage.append(Uint8Array.prototype.slice.call(chunk, offset, end));
      if (length === 0) position = next;
      length += end - offset;
      offset = end;
      if (boundary >= 0 && end === boundary + 1) {
        const record = { position, length };
        length = 0;
        yield record;
      }
      if (++scanned % 1024 === 0) await yieldTurn(signal);
    }
  }
  if (length) {
    if (length >= limit) throw new Diagnostic("shuf: maxInputBytes limit exceeded\n");
    await storage.append(Uint8Array.of(delimiter));
    yield { position, length: length + 1 };
  }
}
