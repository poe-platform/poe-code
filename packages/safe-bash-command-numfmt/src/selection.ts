import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { byteText, textBytes, quote, NumfmtDiagnostic } from "./presentation.js";
import { parseFields, unitSize } from "./numeric.js";
export const unitPrefixes = "KMGTPEZYRQ";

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

