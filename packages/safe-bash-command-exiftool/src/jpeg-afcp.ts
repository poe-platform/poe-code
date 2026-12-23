import { readIptc } from "./jpeg-app.js";
import type { AddJpegTag } from "./jpeg-exif.js";
import type { Resources } from "./resources.js";

export function readAfcp(bytes: Uint8Array, resources: Resources, add: AddJpegTag): void {
  const footer = bytes.length - 12;
  if (footer < 0 || bytes[footer] !== 65 || bytes[footer + 1] !== 88 || bytes[footer + 2] !== 83
    || (bytes[footer + 3] !== 33 && bytes[footer + 3] !== 42)) return;
  resources.admit("work", 24);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const little = bytes[footer + 3] === 42;
  // AFCP's footer and directory entries contain absolute file offsets.
  const start = view.getUint32(footer + 4, little);
  if (start > footer - 12 || view.getUint32(start) !== view.getUint32(footer)) throw new Error("Invalid AFCP header");
  const count = view.getUint16(start + 6, little);
  if (count > Math.floor((footer - start - 12) / 12)) throw new Error("Truncated AFCP directory");
  for (let index = 0; index < count; index++) {
    resources.admit("work", 12);
    const entry = start + 12 + index * 12;
    const length = view.getUint32(entry + 4, little), offset = view.getUint32(entry + 8, little);
    if (length >= 0x80000000 || offset > footer || length > footer - offset) throw new Error("Invalid AFCP dataset bounds");
    if (view.getUint32(entry) !== 0x49505443) continue; // IPTC
    resources.admit("work", length);
    readIptc(bytes.subarray(offset, offset + length), offset, resources, add, "IPTC2");
  }
}
