import { RustInflater } from "safe-bash-byte-codec-engine";
import type { MediaBudgetTracker, MediaProbeFrame } from "../types.js";

/** Read PNG frame metadata without retaining inflated profiles or decoding pixels. */
export function pngFrameMetadata(bytes: Uint8Array, budget: MediaBudgetTracker): Pick<MediaProbeFrame, "tags" | "side_data_list"> {
  const tags: Record<string, string> = Object.create(null);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let allocated = 0, retained = 0;
  let idat = false, cicp = false;
  let profile: { side_data_type: string; name: string; size: number } | undefined;
  const reserve = (size: number) => {
    allocated += size;
    budget.allocateMemory(size);
    return () => { allocated -= size; budget.releaseMemory(size); };
  };
  try {
    for (let at = 8; at + 12 <= bytes.length;) {
      budget.checkCpu();
      const size = view.getUint32(at), start = at + 8, end = start + size;
      if (end + 4 > bytes.length) break;
      const type = view.getUint32(at + 4);
      if (type === 0x49454e44) break; // IEND
      at = end + 4;
      if (type === 0x49444154) idat = true; // IDAT
      if (!idat && type === 0x63494350 && size === 4) cicp = true; // cICP
      const iccp = !idat && type === 0x69434350; // iCCP
      if (!iccp && type !== 0x7a545874 && type !== 0x74455874) continue; // zTXt / tEXt
      const chunk = bytes.subarray(start, end);
      const keyEnd = chunk.subarray(0, 80).indexOf(0);
      if (keyEnd < 1) continue;
      const compressed = iccp || type === 0x7a545874;
      if (compressed && chunk[keyEnd + 1] !== 0) continue;
      reserve(keyEnd * 2 + 64);
      // PNG labels and text use Latin-1, including bytes TextDecoder maps to Windows-1252.
      const key = String.fromCharCode(...chunk.subarray(0, keyEnd));
      const input = chunk.subarray(keyEnd + (compressed ? 2 : 1));
      let value: string | undefined = "", length = 0;
      if (compressed) {
        const release = reserve(4096);
        let inflater: RustInflater | undefined;
        try {
          const output = new Uint8Array(4096);
          inflater = new RustInflater(15, { reserve });
          let offset = 0;
          for (;;) {
            budget.checkCpu();
            const step = inflater.push(input.subarray(offset), output);
            offset += step.read;
            length += step.written;
            if (!iccp) {
              // Account both the text chunks and the eventual contiguous string.
              reserve(step.written * 4);
              value += String.fromCharCode(...output.subarray(0, step.written));
            }
            if (step.status === 1) break;
            if (step.status !== 0 || !step.read && !step.written) { value = undefined; break; }
          }
        } finally { inflater?.close(); release(); }
      } else {
        for (let offset = 0; offset < input.length; offset += 4096) {
          budget.checkCpu();
          const part = input.subarray(offset, offset + 4096);
          reserve(part.length * 4);
          value += String.fromCharCode(...part);
        }
      }
      if (value !== undefined) {
        if (iccp) {
          profile = { side_data_type: "ICC profile", name: key, size: length };
        } else {
          const zero = value.indexOf("\0");
          tags[key] = zero < 0 ? value : value.slice(0, zero);
        }
      }
    }
    budget.checkCpu();
    for (const [key, value] of Object.entries(tags)) retained += (key.length + value.length) * 2 + 64;
    if (cicp) profile = undefined;
    const metadata: Pick<MediaProbeFrame, "tags" | "side_data_list"> = {
      ...(retained ? { tags } : {}),
      ...(profile ? { side_data_list: [profile] } : {})
    };
    if (profile) retained += profile.name.length * 2 + 64;
    return metadata;
  } finally { budget.releaseMemory(allocated - retained); }
}
