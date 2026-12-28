import { singleByteTables } from "@poe-code/spreadsheet-engine/encoding/tables";
import type { Cell } from "@poe-code/spreadsheet-engine";
import type { ByteSource } from "@poe-code/spreadsheet-engine/contracts";

/** Calc's separator declaration is a whole row and always uses ASCII double quotes. */
export function starCalcCsvMarker(text: string, separator: string, quote: string): string | undefined {
  if (text.length !== 5 || !/^sep=.$/.test(text)) return undefined;
  return quote ? `"sep=${separator}"` : `sep=${separator}`;
}

/** Inspect only the first row of a replayable, row-major source. Keep CSV bytes streaming. */
export async function* starCalcCsvStream(chunks: ByteSource, cells: AsyncIterable<Cell> | Iterable<Cell>,
  separator: string, quote: string, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  let marker: string | undefined;
  for await (const cell of cells) {
    signal.throwIfAborted();
    if (cell.row > 0) break;
    const value = cell.cachedResult ?? cell.value;
    if (cell.column === 0 && value.kind === "string") marker = starCalcCsvMarker(value.value, separator, quote);
    else if (value.kind !== "blank" && !(value.kind === "string" && value.value === "")) { marker = undefined; break; }
  }
  let first = marker !== undefined;
  if (first) yield new TextEncoder().encode(marker + "\n");
  for await (const chunk of chunks) {
    signal.throwIfAborted();
    if (first) {
      const newline = chunk.indexOf(10);
      if (newline === -1) continue;
      first = false;
      if (newline + 1 < chunk.length) yield chunk.subarray(newline + 1);
    } else yield chunk;
  }
}

export function starCalcCsvOptions(filterOptions?: string): { separator: string; quote: string; quoteAll: boolean; exportFormulas: boolean; saveAsShown: boolean; charset: string; sheet: number; includeBOM: boolean } {
  const parts = filterOptions?.split(",") ?? [];
  const separator = Number.parseInt(parts[0] ?? "44", 10);
  const quote = Number.parseInt(parts[1] ?? "34", 10);
  return {
    separator: Number.isFinite(separator) && separator > 0 ? String.fromCharCode(separator) : ",",
    quote: quote === 0 ? "" : Number.isFinite(quote) && quote > 0 ? String.fromCharCode(quote) : '"',
    quoteAll: parts.length === 4 || parts[6] === "true",
    saveAsShown: !!filterOptions && parts[8] !== "false",
    sheet: Number.isSafeInteger(Number(parts[11])) && Number(parts[11]) >= -1 ? Number(parts[11]) : 0,
    charset: parts[2] || "76",
    includeBOM: parts[13] === "true",
    exportFormulas: parts[9] === "true"
  };
}

/** One encoder per CSV output, including its initial UTF-16 or requested UTF-8 signature. */
export function starCalcCsvEncoder(charset: string, includeBOM = false): { encode(text: string): Uint8Array } {
  if (charset === "65535") {
    let first = true;
    return { encode(text) {
      const offset = first ? 2 : 0;
      first = false;
      const bytes = new Uint8Array(offset + text.length * 2), view = new DataView(bytes.buffer);
      if (offset) view.setUint16(0, 0xfeff, true);
      for (let i = 0; i < text.length; i++) view.setUint16(offset + i * 2, text.charCodeAt(i), true);
      return bytes;
    } };
  }
  if (charset === "1" || charset === "12") {
    const mapping = new Map<string, number>(), table = singleByteTables[charset === "12" ? "iso-8859-1" : "windows-1252"]!;
    for (let byte = 0; byte < 256; byte++) {
      if (table[byte] !== "\uffff") mapping.set(table[byte]!, byte);
    }
    return { encode: text => Uint8Array.from(text, character => mapping.get(character) ?? 63) };
  }
  const encoder = new TextEncoder();
  if (!includeBOM) return encoder;
  let first = true;
  return { encode(text) {
    const bytes = encoder.encode(first ? "\ufeff" + text : text);
    first = false;
    return bytes;
  } };
}
