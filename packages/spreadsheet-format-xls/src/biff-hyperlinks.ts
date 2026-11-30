import type { Range } from "@poe-code/spreadsheet-ast";
import { Binary, invalidBiff } from "./biff-binary.js";

/** MS-OSHARED Hyperlink inside the BIFF8 HLINK range. */
export function readBiffHyperlink(data: Binary): { range: Range; target: string; type: string } | undefined {
  data.check(0, 32);
  const range = { startRow: data.u16(0), endRow: data.u16(2), startColumn: data.u16(4), endColumn: data.u16(6) };
  if (range.startRow > range.endRow || range.startColumn > range.endColumn || range.endColumn > 255)
    invalidBiff("invalid hyperlink range");
  const guid = [0xd0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0, 0xaa, 0, 0x4b, 0xa9, 0x0b];
  if (!guid.every((byte, i) => data.u8(8 + i) === byte) || data.u32(24) !== 2) return undefined;
  const flags = data.u32(28);
  let at = 32;
  const string = (bytes: number, padded = false): string => {
    if (bytes < 2 || bytes % 2) invalidBiff("invalid hyperlink string length");
    const value = data.slice(at, bytes); at += bytes;
    let end = 0;
    while (end < bytes && (value[end] !== 0 || value[end + 1] !== 0)) end += 2;
    if (end === bytes || !padded && end !== bytes - 2) invalidBiff("invalid hyperlink string terminator");
    return new TextDecoder("utf-16le").decode(value.subarray(0, end));
  };
  const counted = (): string => { const length = data.u32(at); at += 4; return string(length * 2); };
  if (flags & 0x10) counted(); // Display name is not the destination or cell label.
  if (flags & 0x80) counted();
  let target = "", type = "GnmHLinkCurWB";
  if (flags & 1) {
    type = "GnmHLinkURL";
    if (flags & 0x100) target = counted();
    else {
      data.check(at, 16);
      if (!guid.every((byte, i) => data.u8(at + i) === (i === 0 ? 0xe0 : byte))) return undefined;
      at += 16;
      const length = data.u32(at); at += 4;
      // URL monikers can include a fixed binary extension after the NUL.
      target = string(length, true);
    }
  }
  if (flags & 8) { const location = counted(); target += target ? `#${location}` : location; }
  if (!(flags & 9)) return undefined;
  if (target.startsWith("mailto:")) type = "GnmHLinkEMail";
  return { range, target, type };
}
