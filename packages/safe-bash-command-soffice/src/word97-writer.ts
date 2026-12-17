import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { DocBlock } from "./html.js";

/** MS-DOC Word97: Unicode body, one CLX piece, default paragraph/character runs. */
export function writeWord97(blocks: readonly DocBlock[], signal: AbortSignal): Uint8Array {
  if (blocks.some(block => !["paragraph", "heading"].includes(block.kind)))
    throw new Error("DOC export supports body paragraphs; tables and embedded objects are unsupported");
  const text = blocks.map(block => (block.text ?? "").replaceAll("\r\n", "\n").replaceAll("\n", "\v")).join("\r") + "\r";
  const start = 2048, end = start + text.length * 2;
  const chp = Math.ceil(end / 512), pap = chp + 1;
  const word = new Uint8Array((pap + 1) * 512), fib = new DataView(word.buffer);
  fib.setUint16(0, 0xa5ec, true); fib.setUint16(2, 0xc1, true); fib.setUint16(6, 0x409, true);
  fib.setUint16(10, 0x1204, true); fib.setUint16(12, 0xbf, true);
  fib.setUint32(24, start, true); fib.setUint32(28, end, true);
  fib.setUint16(32, 14, true); fib.setUint16(62, 22, true);
  fib.setUint32(64, word.length, true); fib.setUint32(76, text.length, true); fib.setUint16(152, 93, true);
  for (let i = 0; i < text.length; i++) { if (i % 4096 === 0) signal.throwIfAborted(); fib.setUint16(start + i * 2, text.charCodeAt(i), true); }
  // One FKP per property kind. Zero CHPX and Normal-style PAPX use defaults.
  for (const page of [chp, pap]) { fib.setUint32(page * 512, start, true); fib.setUint32(page * 512 + 4, end, true); word[page * 512 + 511] = 1; }
  word[pap * 512 + 8] = 250; word[pap * 512 + 500] = 1;
  const table = new Uint8Array(256);
  let offset = 0;
  const pair = (index: number, bytes: Uint8Array) => { fib.setUint32(154 + index * 8, offset, true); fib.setUint32(158 + index * 8, bytes.length, true); table.set(bytes, offset); offset += bytes.length; };
  // Empty style sheet, with the required STSHI header and standard built-in fonts.
  const styles = new Uint8Array(20), style = new DataView(styles.buffer);
  style.setUint16(0, 18, true); style.setUint16(4, 10, true); style.setUint16(8, 15, true);
  pair(1, styles);
  for (const [index, page] of [[12, chp], [13, pap]]) {
    const bte = new Uint8Array(12), value = new DataView(bte.buffer);
    value.setUint32(0, start, true); value.setUint32(4, end, true); value.setUint32(8, page!, true); pair(index!, bte);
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
