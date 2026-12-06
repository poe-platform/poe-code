import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { byteText, textBytes, digit, quote, NumfmtDiagnostic } from "./presentation.js";
import { parseFields, unitSize } from "./numeric.js";
const unsignedMaximum = (1n << 64n) - 1n;
export const unitPrefixes = "KMGTPEZYRQ";

export function decimal(text: string, offset = 0): { value: bigint; end: number; found: boolean; overflow: boolean } {
  const start = offset;
  while (text[offset] === " " || (text.charCodeAt(offset) >= 9 && text.charCodeAt(offset) <= 13)) offset++;
  const negative = text[offset] === "-";
  if (negative || text[offset] === "+") offset++;
  const digits = offset;
  let value = 0n;
  while (digit(text[offset])) { if (value <= unsignedMaximum) value = value * 10n + BigInt(text.charCodeAt(offset) - 48); offset++; }
  return { value: negative ? -value : value, end: offset === digits ? start : offset, found: offset !== digits, overflow: value > unsignedMaximum };
}

export function fields(text: string, unicode: boolean, maxFieldRanges: number): [bigint, bigint][] {
  const bytes = parseFields(textBytes(text), maxFieldRanges);
  if (bytes[0] === 6) throw new PublicDiagnostic("field range limit exceeded");
  if (bytes[0] !== 0) {
    const invalid = byteText(bytes.subarray(1));
    const message = bytes[0] === 4 ? `field number ${quote(invalid, unicode)} is too large`
      : bytes[0] === 5 ? `invalid field value ${quote(invalid, unicode)}`
      : ["", "invalid field range", "fields are numbered from 1", "invalid decreasing range"][bytes[0]!]!;
    throw new NumfmtDiagnostic(message, 1, true);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ranges: [bigint, bigint][] = [];
  for (let offset = 1; offset < bytes.length; offset += 16) {
    ranges.push([view.getBigUint64(offset, true), view.getBigUint64(offset + 8, true)]);
  }
  return ranges;
}

export function unit(text: string, unicode: boolean): bigint {
  const value = unitSize(text);
  if (value === 0n) throw new NumfmtDiagnostic(`invalid unit size: ${quote(text, unicode)}`);
  return value;
}

