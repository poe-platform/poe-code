import type { MediaBudgetTracker, MediaProbeFrame } from './types.js';
import type { Mp4SampleSteps, Mp4TableRange } from './mp4-sample-source.js';

/** Inspect length-prefixed SEI without copying RBSP payloads or decoding pictures. */
export function h264UnregisteredSei(data: Uint8Array, lengthSize: number, budget: MediaBudgetTracker): MediaProbeFrame['side_data_list'] {
  const steps = h264UnregisteredSeiSteps({ payloadOffset: 0, payloadSize: data.length }, lengthSize, budget);
  let next = steps.next();
  while (!next.done) {
    if (next.value.kind !== 'read') throw new Error('Unexpected H.264 SEI step');
    next = steps.next(data.subarray(next.value.offset, next.value.offset + next.value.length));
  }
  return next.value;
}

/** Share SEI parsing with bounded asynchronous MP4 sample reads. */
export function* h264UnregisteredSeiSteps(table: Mp4TableRange, lengthSize: number, budget: MediaBudgetTracker): Mp4SampleSteps<NonNullable<MediaProbeFrame['side_data_list']>> {
  const rows: { side_data_type: string }[] = [];
  let offset = table.payloadOffset;
  const sampleEnd = offset + table.payloadSize;
  while (sampleEnd - offset > lengthSize) {
    budget.checkCpu();
    const prefix = (yield { kind: 'read', table, offset, length: lengthSize + 1 }) as Uint8Array;
    let length = 0;
    for (let i = 0; i < lengthSize; i++) length = length * 256 + prefix[i]!;
    offset += lengthSize;
    if (!length || length > sampleEnd - offset) break;
    const end = offset + length;
    const type = prefix[lengthSize]! & 31;
    offset++;
    if (type === 6) {
      let zeros = 0, chunkOffset = offset;
      let chunk: Uint8Array = new Uint8Array();
      function* byte(): Mp4SampleSteps<number> {
        while (offset < end) {
          if ((offset & 1023) === 0) budget.checkCpu();
          if (offset >= chunkOffset + chunk.length) {
            chunkOffset = offset;
            chunk = (yield { kind: 'read', table, offset, length: Math.min(1024, end - offset) }) as Uint8Array;
          }
          const value = chunk[offset++ - chunkOffset]!;
          if (zeros === 2 && value === 3) { zeros = 0; continue; }
          zeros = value === 0 ? zeros + 1 : 0;
          return value;
        }
        return -1;
      }
      while (offset < end) {
        let payloadType = 0, size = 0, value: number;
        do { value = yield* byte(); if (value < 0) return rows; payloadType += value; } while (value === 255);
        if (payloadType === 128 && offset === end) break; // rbsp_trailing_bits
        do { value = yield* byte(); if (value < 0) return rows; size += value; } while (value === 255);
        if (size > end - offset) break;
        for (let i = 0; i < size; i++) if ((yield* byte()) < 0) return rows;
        if (payloadType === 5 && size >= 16) {
          budget.allocateMemory(64);
          rows.push({ side_data_type: 'H.26[45] User Data Unregistered SEI message' });
        }
      }
    }
    offset = end;
  }
  return rows;
}
