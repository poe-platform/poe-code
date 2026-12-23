import type { AddJpegTag } from "./jpeg-exif.js";
import type { Resources } from "./resources.js";

/** Ricoh's ordinary single-segment APP5 directory (ExifTool Ricoh::RMETA). */
export function readRicohRmeta(bytes: Uint8Array, absolute: number, resources: Resources, add: AddJpegTag): void {
  if (bytes.length < 26) throw new Error("Truncated Ricoh RMETA header");
  const little = bytes[6] === 73 && bytes[7] === 73;
  if (!little && !(bytes[6] === 77 && bytes[7] === 77) && !(bytes[6] === 0 && bytes[7] === 0)) throw new Error("Invalid Ricoh RMETA byte order");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  // Nonzero segment numbers contain audio or barcode continuations, not this directory.
  if (view.getUint16(10, little) !== 0) return;
  let cursor = 6 + view.getUint16(14, little);
  if (cursor < 16 || cursor > bytes.length - 10) throw new Error("Invalid Ricoh RMETA directory offset");
  const count = view.getUint16(cursor, little);
  if (count > 100) throw new Error("Invalid Ricoh RMETA entry count");
  cursor += 10;
  let names: string[] = [], values: string[] = [];
  let valueOffset = 0, numberOffset: number | undefined;
  while (cursor <= bytes.length - 4) {
    resources.admit("work", 16);
    const type = view.getUint16(cursor, little), size = view.getUint16(cursor + 2, little);
    if (!size) break;
    cursor += 4;
    const length = size - 2;
    if (length < 0 || length > bytes.length - cursor) throw new Error("Truncated Ricoh RMETA section");
    if (type === 1 || type === 2 || type === 18) {
      resources.admit("work", length);
      resources.admit("decoded", length * 2);
      resources.admit("retained", length * 6 + (count + 1) * 64);
      const strings = new TextDecoder("latin1").decode(bytes.subarray(cursor, cursor + length)).split("\0", count + 1);
      if (type === 1) names = strings;
      else { values = strings; valueOffset = cursor; }
    } else if (type === 3) {
      if (length < count * 2) throw new Error("Truncated Ricoh RMETA section 3");
      numberOffset = cursor;
    }
    cursor += length;
  }
  for (let index = 0; index < count; index++) {
    resources.admit("work", 16);
    const display = values[index] ?? "";
    if (names[index]?.toLowerCase() === "condition") {
      resources.admit("decoded", 10);
      resources.admit("retained", 10);
      const value = numberOffset !== undefined ? String(view.getUint16(numberOffset + index * 2, little)) : display;
      add("Condition", value, "RMETA", absolute + (display ? valueOffset : (numberOffset ?? 0) + index * 2), { printValue: display || value });
    }
    valueOffset += display.length + 1;
  }
}
