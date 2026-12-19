import { readVint } from "./containers/ebml.js";
import type { MediaBudgetTracker, MediaProbePacket } from "./types.js";

/** Read addition headers only; the coded alpha payload stays in the input buffer. */
export function mkvBlockAdditionSideData(bytes: Uint8Array, budget?: MediaBudgetTracker): MediaProbePacket["side_data_list"] {
  const rows: { side_data_type: string }[] = [];
  for (let offset = 0; offset < bytes.length;) {
    budget?.checkCpu();
    const id = readVint(bytes, offset, false);
    if (!id) break;
    offset += id.length;
    const size = readVint(bytes, offset, true);
    if (!size || size.unknownSize) break;
    offset += size.length;
    if (size.value > bytes.length - offset) break;
    const end = offset + size.value;
    if (id.value === 0xa6) { // BlockMore
      const more = bytes.subarray(offset, end);
      for (let pos = 0; pos < more.length;) {
        budget?.checkCpu();
        const child = readVint(more, pos, false);
        if (!child) break;
        pos += child.length;
        const length = readVint(more, pos, true);
        if (!length || length.unknownSize) break;
        pos += length.length;
        if (length.value > more.length - pos) break;
        if (child.value === 0xa5 && length.value) { // BlockAdditional
          budget?.allocateMemory(64);
          rows.push({ side_data_type: "Matroska BlockAdditional" });
          break;
        }
        pos += length.value;
      }
    }
    offset = end;
  }
  return rows.length ? rows : undefined;
}
