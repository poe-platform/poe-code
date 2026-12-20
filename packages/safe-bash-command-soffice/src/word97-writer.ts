import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { DocBlock } from "./html.js";

/** MS-DOC Word97: Unicode body, one CLX piece, default paragraphs and scoped bold/italic/underline/strike character runs. */
export function writeWord97(blocks: readonly DocBlock[], signal: AbortSignal): Uint8Array {
  signal.throwIfAborted();
  if (blocks.some(block => !["paragraph", "heading"].includes(block.kind)))
    throw new Error("DOC export supports body paragraphs; tables and embedded objects are unsupported");
  const text = blocks.map(block => (block.text ?? "").replaceAll("\r\n", "\n").replaceAll("\n", "\v")).join("\r") + "\r";
  const start = 2048, end = start + text.length * 2;
  const runs: {end: number; bold: boolean; italic: boolean; underline: boolean; strike: boolean}[] = [];
  let position = start;
  for (const block of blocks) {
    signal.throwIfAborted();
    const source = block.text ?? "", styles = block.styles ?? [];
    let styleIndex = 0;
    for (let i = 0; i <= source.length; i++) {
      if (i % 4096 === 0) signal.throwIfAborted();
      // CRLF becomes one line break; offsets in styles refer to the source UTF-16.
      if (source[i] === "\r" && source[i + 1] === "\n") continue;
      while (styles[styleIndex] && styles[styleIndex]!.end <= i) styleIndex++;
      const style = styles[styleIndex];
      const bold = i < source.length && style !== undefined && style.start <= i && style.bold;
      const italic = i < source.length && style !== undefined && style.start <= i && style.italic;
      const underline = i < source.length && style !== undefined && style.start <= i && style.underline === 1;
      const strike = i < source.length && style !== undefined && style.start <= i && style.strike === true;
      position += 2;
      const previous = runs.at(-1);
      if (previous?.bold === bold && previous.italic === italic && previous.underline === underline && previous.strike === strike) previous.end = position;
      else runs.push({end: position, bold, italic, underline, strike});
    }
  }
  if (!runs.length) runs.push({end, bold: false, italic: false, underline: false, strike: false});
  // Share the fifteen non-default property combinations in each 512-byte FKP.
  // Payloads grow backward; FC/offset entries grow forward, leaving byte 511 for the count.
  const properties = [{offset: 0, bytes: [0]}];
  let propertyStart = 510;
  for (let flags = 1; flags < 16; flags++) {
    const bytes = [0];
    if (flags & 1) bytes.push(0x35, 0x08, 1); // sprmCFBold.
    if (flags & 2) bytes.push(0x36, 0x08, 1); // sprmCFItalic.
    if (flags & 4) bytes.push(0x3e, 0x2a, 1); // sprmCKul: single underline.
    if (flags & 8) bytes.push(0x37, 0x08, 1); // sprmCFStrike: single strikethrough.
    bytes[0] = bytes.length - 1;
    propertyStart -= Math.ceil(bytes.length / 2) * 2;
    properties.push({offset: propertyStart, bytes});
  }
  const runsPerPage = Math.floor((propertyStart - 4) / 5);
  const characterPages = Math.ceil(runs.length / runsPerPage);
  const chp = Math.ceil(end / 512), pap = chp + characterPages;
  const word = new Uint8Array((pap + 1) * 512), fib = new DataView(word.buffer);
  fib.setUint16(0, 0xa5ec, true); fib.setUint16(2, 0xc1, true); fib.setUint16(6, 0x409, true);
  fib.setUint16(10, 0x1204, true); fib.setUint16(12, 0xbf, true);
  fib.setUint32(24, start, true); fib.setUint32(28, end, true);
  fib.setUint16(32, 14, true); fib.setUint16(62, 22, true);
  fib.setUint32(64, word.length, true); fib.setUint32(76, text.length, true); fib.setUint16(152, 93, true);
  for (let i = 0; i < text.length; i++) { if (i % 4096 === 0) signal.throwIfAborted(); fib.setUint16(start + i * 2, text.charCodeAt(i), true); }
  for (let page = 0; page < characterPages; page++) {
    signal.throwIfAborted();
    const offset = (chp + page) * 512, first = page * runsPerPage, count = Math.min(runsPerPage, runs.length - first);
    fib.setUint32(offset, first ? runs[first - 1]!.end : start, true);
    for (let i = 0; i < count; i++) {
      const run = runs[first + i]!;
      fib.setUint32(offset + (i + 1) * 4, run.end, true);
      const flags = Number(run.bold) | Number(run.italic) << 1 | Number(run.underline) << 2 | Number(run.strike) << 3;
      if (flags) {
        const property = properties[flags]!;
        word[offset + (count + 1) * 4 + i] = property.offset / 2;
        word.set(property.bytes, offset + property.offset);
      }
      // A zero CHPX pointer restores default formatting on adjacent plain runs.
    }
    word[offset + 511] = count;
  }
  // One Normal-style PAPX covers the body.
  fib.setUint32(pap * 512, start, true); fib.setUint32(pap * 512 + 4, end, true); word[pap * 512 + 511] = 1;
  word[pap * 512 + 8] = 250; word[pap * 512 + 500] = 1;
  const table = new Uint8Array(256 + (characterPages - 1) * 8);
  let offset = 0;
  const pair = (index: number, bytes: Uint8Array) => { fib.setUint32(154 + index * 8, offset, true); fib.setUint32(158 + index * 8, bytes.length, true); table.set(bytes, offset); offset += bytes.length; };
  // Empty style sheet, with the required STSHI header and standard built-in fonts.
  const styles = new Uint8Array(20), style = new DataView(styles.buffer);
  style.setUint16(0, 18, true); style.setUint16(4, 10, true); style.setUint16(8, 15, true);
  pair(1, styles);
  for (const [index, page] of [[12, chp], [13, pap]]) {
    const count = index === 12 ? characterPages : 1;
    const bte = new Uint8Array(count * 8 + 4), value = new DataView(bte.buffer);
    value.setUint32(0, start, true);
    for (let i = 0; i < count; i++) {
      value.setUint32((i + 1) * 4, index === 12 ? runs[Math.min((i + 1) * runsPerPage, runs.length) - 1]!.end : end, true);
      value.setUint32((count + 1) * 4 + i * 4, page! + i, true);
    }
    pair(index!, bte);
  }
  const clx = new Uint8Array(21), piece = new DataView(clx.buffer);
  clx[0] = 2; piece.setUint32(1, 16, true); piece.setUint32(9, text.length, true); piece.setUint32(15, start, true);
  pair(33, clx);
  // DOPBASE with ordinary facing-independent page settings.
  pair(31, new Uint8Array(84));
  return writeCfb(new Map([["WordDocument", word], ["1Table", table.subarray(0, offset)]]), {
    signal, limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" }, own() {}
  });
}
