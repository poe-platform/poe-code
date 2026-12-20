import type { MediaBudgetTracker } from "../types.js";

/** Count complete APP2 ICC segments without retaining or assembling profile bytes. */
export function jpegIccSize(bytes: Uint8Array, budget: MediaBudgetTracker): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let seen: Uint8Array | undefined;
  let count = 0, received = 0, size = 0;
  try {
    for (let at = 2; at + 1 < bytes.length;) {
      budget.checkCpu();
      if (bytes[at++] !== 0xff) continue;
      const marker = bytes[at]!;
      if (marker === 0xff) continue;
      at++;
      if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
      if (marker === 0xd8 || marker === 0x01 || marker >= 0xd0 && marker <= 0xd7) continue;
      if (at + 2 > bytes.length) return undefined;
      const length = view.getUint16(at), start = at + 2;
      if (length < 2 || at + length > bytes.length) return undefined;
      at += length;
      if (marker !== 0xe2 || length < 16 ||
          view.getUint32(start) !== 0x4943435f || // ICC_
          view.getUint32(start + 4) !== 0x50524f46 || // PROF
          view.getUint32(start + 8) !== 0x494c4500) continue; // ILE\0
      const index = bytes[start + 12]!, total = bytes[start + 13]!;
      if (!index || index > total || count && count !== total) return undefined;
      if (!seen) {
        budget.allocateMemory(total + 1);
        seen = new Uint8Array(total + 1);
        count = total;
      }
      if (seen[index]) return undefined;
      seen[index] = 1;
      received++;
      size += length - 16;
    }
    return received === count && size > 0 ? size : undefined;
  } finally {
    if (seen) budget.releaseMemory(seen.byteLength);
  }
}
