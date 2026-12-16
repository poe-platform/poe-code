import type { ByteSource } from "safe-bash-contracts";
import { SortRecord, SortStorage, readRecords } from "./records.js";
import type { RecordCompare } from "./merge.js";
import { SortRuns } from "./runs.js";
import { sortRecords } from "./work.js";

/** Packed payload and three integer tables share half the working budget. The
 * other half remains available to the storage cache and streaming fallback. */
export async function packedSort(
  sources: Iterable<ByteSource>, delimiter: number, resources: SortStorage, runs: SortRuns,
  direction: number, unique: boolean, fragments: boolean, recordCompare: RecordCompare,
): Promise<{ output: ByteSource } | { records: AsyncIterable<SortRecord> }> {
  const capacity = Math.min(0xfffffff0, Math.floor(resources.memoryBytes / 4) - 16 * 1024);
  let bytes = new Uint8Array(capacity);
  let ends = new Uint32Array(Math.floor(capacity / 12));
  let count = 0, size = 0, start = 0;
  const work = resources.work;
  const compare = (left: number, right: number): number | Promise<number> => {
    resources.context.signal.throwIfAborted();
    const a = left ? ends[left - 1]! : 0, b = right ? ends[right - 1]! : 0;
    const al = ends[left]! - a, bl = ends[right]! - b;
    const length = Math.min(al, bl);
    let result = 0;
    for (let i = 0; i < length; i++) {
      result = bytes[a + i]! - bytes[b + i]!;
      if (result) break;
    }
    const checkpoint = work.charge(2 * length + 1);
    const order = (result || al - bl) * direction;
    return checkpoint ? checkpoint.then(() => order) : order;
  };
  const order = async () => {
    resources.context.signal.throwIfAborted();
    const ids = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      const checkpoint = work.charge();
      if (checkpoint) await checkpoint;
      ids[i] = i;
    }
    return sortRecords(ids, compare, work);
  };
  const records = async function* (): AsyncGenerator<SortRecord> {
    const ids = await order();
    for (const id of ids) {
      resources.context.signal.throwIfAborted();
      const offset = id ? ends[id - 1]! : 0;
      const length = ends[id]! - offset;
      try { yield new SortRecord(length, bytes.subarray(offset, offset + length), undefined, 0); }
      finally { resources.admission.release(length); }
    }
  };
  const inputs = sources[Symbol.iterator]();
  let source = inputs.next();
  while (!source.done) {
    const { iterator, close } = resources.reader(source.value);
    let failed = false;
    try {
      while (true) {
        const next = await iterator.next();
        if (next.done) break;
        const chunk = next.value;
        resources.admitInput(chunk.length);
        const checkpoint = work.charge(chunk.length);
        if (checkpoint) await checkpoint;
        let offset = 0;
        while (offset < chunk.length) {
          const end = chunk.indexOf(delimiter, offset);
          const stop = end < 0 ? chunk.length : end;
          const length = size - start + stop - offset;
          if (count === ends.length || stop - offset > bytes.length - size || length > resources.recordBytes) {
            // The current chunk has already been charged. Resume from owned
            // pending bytes and its unread suffix without reopening any input.
            const pending = bytes.slice(start, size);
            await runs.add(await runs.save(records()));
            bytes = new Uint8Array(0);
            ends = new Uint32Array(0);
            const remainder = async function* (): ByteSource {
              if (pending.length) yield pending;
              yield chunk.subarray(offset);
              while (true) {
                const next = await iterator.next();
                if (next.done) break;
                resources.admitInput(next.value.length);
                const checkpoint = work.charge(next.value.length);
                if (checkpoint) await checkpoint;
                yield next.value;
              }
            };
            const rest = async function* (): AsyncGenerator<SortRecord> {
              yield* readRecords(remainder(), delimiter, resources, true);
              for (let next = inputs.next(); !next.done; next = inputs.next()) yield* readRecords(next.value, delimiter, resources);
            };
            const sorted = await new SortRuns(resources, recordCompare).sort(rest(), work);
            await runs.add(await runs.save(sorted));
            return { records: runs.finish() };
          }
          if (end >= 0) resources.admitRecord(length);
          bytes.set(chunk.subarray(offset, stop), size);
          size += stop - offset;
          if (end < 0) break;
          ends[count++] = size;
          start = size;
          offset = end + 1;
        }
      }
      if (size > start) {
        resources.admitRecord(size - start);
        ends[count++] = size;
        start = size;
      }
    } catch (error) { failed = true; throw error; }
    finally { await close().catch(error => { if (!failed) throw error; }); }
    source = inputs.next();
  }
  const ids = await order();
  return { output: (async function* (): ByteSource {
    const output = new Uint8Array(16 * 1024);
    const separator = Uint8Array.of(delimiter);
    let used = 0, previous: number | undefined;
    for (const id of ids) {
      resources.context.signal.throwIfAborted();
      const offset = id ? ends[id - 1]! : 0;
      const length = ends[id]! - offset;
      resources.admission.release(length);
      if (unique && previous !== undefined) {
        const compared = compare(previous, id);
        if ((typeof compared === "number" ? compared : await compared) === 0) continue;
      }
      previous = id;
      const checkpoint = work.charge(length + 1);
      if (checkpoint) await checkpoint;
      // Named outputs retain payload/delimiter admission boundaries. Stdout can
      // emit blocks directly without per-record generators or sink promises.
      if (fragments) {
        if (length) yield bytes.subarray(offset, offset + length);
        yield separator;
      } else {
        for (let i = offset; i <= offset + length;) {
          if (used === output.length) { yield output; used = 0; }
          const take = Math.min(output.length - used, offset + length - i);
          output.set(bytes.subarray(i, i + take), used);
          used += take; i += take;
          if (i === offset + length && used < output.length) { output[used++] = delimiter; i++; }
        }
      }
    }
    if (used) yield output.subarray(0, used);
  })() };
}
