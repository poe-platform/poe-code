import type { AddJpegTag } from "./jpeg-exif.js";
import type { Resources } from "./resources.js";

/** Photo Mechanic stores IPTC-format soft edits before a length and cbipcbbl footer. */
export function readPhotoMechanic(bytes: Uint8Array, absolute: number, resources: Resources, add: AddJpegTag): void {
  if (bytes.length < 12) return;
  resources.admit("work", 12);
  for (let i = 0; i < 8; i++) if (bytes[bytes.length - 8 + i] !== "cbipcbbl".charCodeAt(i)) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const end = bytes.length - 12;
  const size = view.getUint32(end);
  if (size & 0x80000000 || size > end) throw new Error("Invalid PhotoMechanic trailer length");
  let cursor = end - size;
  while (cursor < end) {
    resources.admit("work", 16);
    if (bytes[cursor] === 0) {
      // Photo Mechanic may pad the records to 2 KiB with zeroes.
      for (; cursor < end; cursor++) {
        resources.admit("work", 1);
        if (bytes[cursor] !== 0) throw new Error("Invalid PhotoMechanic padding");
      }
      break;
    }
    if (end - cursor < 5 || bytes[cursor] !== 0x1c) throw new Error("Invalid PhotoMechanic dataset");
    const record = bytes[cursor + 1], id = bytes[cursor + 2];
    let length = view.getUint16(cursor + 3);
    cursor += 5;
    if (length & 0x8000) {
      const width = length & 0x7fff;
      if (!width || width > 4 || width > end - cursor) throw new Error("Invalid PhotoMechanic extended length");
      length = 0;
      for (let i = 0; i < width; i++) length = length * 256 + bytes[cursor++]!;
    }
    if (length > end - cursor) throw new Error("Truncated PhotoMechanic dataset");
    if (record === 2 && id === 216) {
      if (length !== 4) throw new Error("Invalid PhotoMechanic Rotation length");
      resources.admit("decoded", 64);
      resources.admit("retained", 128);
      const rotation = view.getInt32(cursor);
      add("Rotation", String(rotation), "PhotoMechanic", absolute + cursor, {
        printValue: rotation >= 0 && rotation <= 3 ? String(rotation * 90) : `Unknown (${rotation})`,
      });
    }
    cursor += length;
  }
}
