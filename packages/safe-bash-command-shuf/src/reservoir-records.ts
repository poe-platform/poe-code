import type { ByteSource } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { Diagnostic } from "./args.js";
import type { ShufStorage } from "./storage.js";
import type { StoredRecord } from "./stored-records.js";

/** Return the discarded record on next() to reuse its buffer. Each of the
 * sample slots and the working slot grows geometrically, so even superseded
 * allocations remain bounded by those slots' largest records, not the stream. */
export async function* reservoirRecords(source: ByteSource, delimiter: number, limit: number,
  signal: AbortSignal, storage: ShufStorage): AsyncGenerator<StoredRecord, void, StoredRecord | undefined> {
  let position = 0, length = 0, capacity = 0, scanned = 0;
  const append = async (bytes: Uint8Array): Promise<void> => {
    if (length + bytes.length > limit) throw new Diagnostic("shuf: maxInputBytes limit exceeded\n");
    if (length + bytes.length > capacity) {
      capacity = Math.max(capacity * 2, length + bytes.length);
      const header = storage.allocate(8 + capacity);
      const metadata = new DataView(new ArrayBuffer(8));
      metadata.setFloat64(0, capacity, true);
      await storage.write(header, new Uint8Array(metadata.buffer));
      const next = header + 8;
      for (let offset = 0; offset < length; offset += 16384) {
        await storage.write(next + offset, await storage.read(position + offset, Math.min(16384, length - offset)));
        await yieldTurn(signal);
      }
      position = next;
    }
    await storage.write(position + length, bytes);
    length += bytes.length;
  };
  for await (const chunk of source) {
    for (let offset = 0; offset < chunk.length;) {
      signal.throwIfAborted();
      const partEnd = Math.min(chunk.length, offset + 16384);
      const relative = chunk.subarray(offset, partEnd).indexOf(delimiter);
      const end = relative < 0 ? partEnd : offset + relative + 1;
      await append(Uint8Array.prototype.slice.call(chunk, offset, end));
      offset = end;
      if (relative >= 0) {
        const reuse = yield { position, length };
        length = 0;
        position = reuse?.position ?? 0;
        if (reuse) {
          const bytes = await storage.read(position - 8, 8);
          capacity = new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);
        } else capacity = 0;
      }
      if (++scanned % 1024 === 0) await yieldTurn(signal);
    }
  }
  if (length) {
    await append(Uint8Array.of(delimiter));
    yield { position, length };
  }
}
