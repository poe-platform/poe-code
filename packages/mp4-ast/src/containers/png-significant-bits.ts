import type { MediaBudgetTracker } from "../types.js";

/** Read PNG significant precision without decoding or copying image data. */
export function pngSignificantBits(bytes: Uint8Array, budget: MediaBudgetTracker): number | undefined {
  const depth = bytes[24], color = bytes[25];
  const channels = color === 0 ? 1 : color === 4 ? 2 : color === 6 ? 4 : 3;
  const maxDepth = color === 3 ? 8 : depth ?? 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let bitsPerSample: number | undefined, transparency = false;
  for (let at = 33; at + 12 <= bytes.length;) {
    budget.checkCpu();
    const size = view.getUint32(at), start = at + 8, end = start + size;
    if (end + 4 > bytes.length) break;
    const type = view.getUint32(at + 4);
    if (type === 0x49444154 || type === 0x49454e44) break; // IDAT / IEND
    if (type === 0x73424954 && size === channels) { // sBIT
      let bits = 0;
      for (let index = start; index < end; index++) bits = Math.max(bits, bytes[index]!);
      if (bits > 0 && bits <= maxDepth) bitsPerSample = bits;
    }
    if (type === 0x74524e53) transparency = true; // tRNS
    at = end + 4;
  }
  // FFmpeg n7.0.2 ignores sBIT when tRNS adds full-depth alpha, in either order.
  return transparency ? undefined : bitsPerSample;
}
