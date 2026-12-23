import { readJpegXmp } from "./jpeg-app.js";
import type { AddJpegTag } from "./jpeg-exif.js";
import type { Resources } from "./resources.js";

// CanonVRD has a 28-byte header and 64-byte footer. The footer's big-endian
// length excludes both; its final FF D9 is not the image's end marker.
export function canonVrdSize(footer: Uint8Array, available: number): number {
  if (footer.length !== 64) return 0;
  const signature = "CANON OPTIONAL DATA\0";
  for (let i = 0; i < signature.length; i++) if (footer[i] !== signature.charCodeAt(i)) return 0;
  const size = new DataView(footer.buffer, footer.byteOffset, footer.length).getUint32(20) + 92;
  return size < 0x80000000 && size <= available ? size : 0;
}

/** CanonVRD.pm: a 28-byte header, typed blocks, and a 64-byte footer. */
export function readCanonVrd(bytes: Uint8Array, minimum: number, resources: Resources, add: AddJpegTag): void {
  if (bytes.length - minimum < 92) return;
  resources.admit("work", 92);
  const signature = "CANON OPTIONAL DATA\0", end = bytes.length - 64;
  for (let index = 0; index < signature.length; index++) {
    if (bytes[end + index] !== signature.charCodeAt(index)) return;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const size = view.getUint32(end + 20), start = end - size - 28;
  if (size + 92 >= 0x80000000 || start < minimum) throw new Error("Invalid CanonVRD trailer length");
  for (let index = 0; index < signature.length; index++) {
    if (bytes[start + index] !== signature.charCodeAt(index)) throw new Error("Invalid CanonVRD header");
  }
  let cursor = start + 28, dr4 = false;
  while (cursor < end) {
    resources.admit("work", 8);
    if (end - cursor < 8) throw new Error("Truncated CanonVRD block");
    const type = view.getUint32(cursor), length = view.getUint32(cursor + 4);
    cursor += 8;
    if (length > end - cursor) throw new Error("Truncated CanonVRD block");
    if (type === 0xffff00f7) dr4 = true;
    // Proprietary edit records and nested MakerNotes stay opaque.
    if (type === 0xffff00f6) {
      resources.admit("work", length);
      resources.admit("retained", 64);
      readJpegXmp(bytes.subarray(cursor, cursor + length), resources, add);
    }
    cursor += length;
  }
  if (!dr4) add("CanonVRD", `(Binary data ${size + 92} bytes, use -b option to extract)`, "File", start,
    { raw: bytes.subarray(start), binary: true });
}
