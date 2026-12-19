import type { MediaBudgetTracker, MediaProbeFrame } from './types.js';

/** Inspect length-prefixed SEI without copying RBSP payloads or decoding pictures. */
export function h264UnregisteredSei(data: Uint8Array, lengthSize: number, budget: MediaBudgetTracker): MediaProbeFrame['side_data_list'] {
  const rows: { side_data_type: string }[] = [];
  let offset = 0;
  while (data.length - offset > lengthSize) {
    budget.checkCpu();
    let length = 0;
    for (let i = 0; i < lengthSize; i++) length = length * 256 + data[offset++]!;
    if (!length || length > data.length - offset) break;
    const end = offset + length;
    const type = data[offset++]! & 31;
    if (type === 6) {
      let zeros = 0;
      const byte = (): number => {
        while (offset < end) {
          if ((offset & 1023) === 0) budget.checkCpu();
          const value = data[offset++]!;
          if (zeros === 2 && value === 3) { zeros = 0; continue; }
          zeros = value === 0 ? zeros + 1 : 0;
          return value;
        }
        return -1;
      };
      while (offset < end) {
        let payloadType = 0, size = 0, value: number;
        do { value = byte(); if (value < 0) return rows; payloadType += value; } while (value === 255);
        if (payloadType === 128 && offset === end) break; // rbsp_trailing_bits
        do { value = byte(); if (value < 0) return rows; size += value; } while (value === 255);
        if (size > end - offset) break;
        for (let i = 0; i < size; i++) if (byte() < 0) return rows;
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
