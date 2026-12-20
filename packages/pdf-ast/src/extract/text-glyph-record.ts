import type { PdfPixelStorage } from "../ast.js";
import type { PdfTextGlyph } from "./stored-text-glyphs.js";
import type { PdfTextRunGlyph } from "./text-glyphs.js";

// Bytes 230–238 of the 240-byte record are reserved for the logical next
// pointer and ordering flags; geometry, run/duplicate links and prefix end at 230.
export const textGlyphLogicalOffset = 230;

type GlyphRecord = PdfTextGlyph & PdfTextRunGlyph & { readonly duplicateNext: number };

/** Private fixed-width records: geometry stays numeric, text stays in caller
 * storage. The two-code-unit prefix preserves lone surrogates without UTF-8. */
export async function appendTextGlyphRecord(storage: PdfPixelStorage, glyph: GlyphRecord, previous: number, signal: AbortSignal): Promise<number> {
  signal.throwIfAborted();
  const bytes = new Uint8Array(240), view = new DataView(bytes.buffer);
  const values = [-1, glyph.duplicateNext, glyph.run, glyph.runAlong, ...glyph.bbox, ...glyph.matrix,
    glyph.baselineY, glyph.advanceWidth, glyph.fontSize, glyph.charCode,
    glyph.color.r, glyph.color.g, glyph.color.b, glyph.storedUnicode!.position, glyph.storedUnicode!.byteLength,
    glyph.storedFontName?.position ?? 0, glyph.storedFontName?.byteLength ?? 0,
    glyph.type3FontSize ?? 0, glyph.type3AdvanceWidth ?? 0, glyph.type3HtmlFontSize ?? 0];
  values.forEach((value, index) => view.setFloat64(index * 8, value));
  view.setUint8(224, Number(!!glyph.vertical) | (glyph.storedFontName ? 2 : 0)
    | (glyph.type3FontSize !== undefined ? 4 : 0) | (glyph.type3AdvanceWidth !== undefined ? 8 : 0)
    | (glyph.type3HtmlFontSize !== undefined ? 16 : 0));
  view.setUint8(225, glyph.unicode.length);
  for (let i = 0; i < glyph.unicode.length; i++) view.setUint16(226 + i * 2, glyph.unicode.charCodeAt(i));
  const position = storage.allocate(bytes.length);
  await storage.write(position, bytes, { signal });
  if (previous !== -1) {
    view.setFloat64(0, position);
    await storage.write(previous, bytes.subarray(0, 8), { signal });
  }
  signal.throwIfAborted();
  return position;
}

export async function readTextGlyphRecord(storage: PdfPixelStorage, position: number, signal: AbortSignal): Promise<{ value: GlyphRecord; next: number }> {
  signal.throwIfAborted();
  const bytes = await storage.read(position, 240, { signal });
  signal.throwIfAborted();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), flags = view.getUint8(224);
  const number = (index: number) => view.getFloat64(index * 8);
  let unicode = "";
  for (let i = 0; i < view.getUint8(225); i++) unicode += String.fromCharCode(view.getUint16(226 + i * 2));
  return { next: number(0), value: {
    duplicateNext: number(1), run: number(2), runAlong: number(3),
    bbox: [number(4), number(5), number(6), number(7)],
    matrix: [number(8), number(9), number(10), number(11), number(12), number(13)],
    baselineY: number(14), advanceWidth: number(15), fontSize: number(16), charCode: number(17),
    color: { r: number(18), g: number(19), b: number(20) }, unicode, fontName: "",
    storedUnicode: { position: number(21), byteLength: number(22), storage },
    ...(flags & 1 ? { vertical: true } : {}),
    ...(flags & 2 ? { storedFontName: { position: number(23), byteLength: number(24), storage } } : {}),
    ...(flags & 4 ? { type3FontSize: number(25) } : {}),
    ...(flags & 8 ? { type3AdvanceWidth: number(26) } : {}),
    ...(flags & 16 ? { type3HtmlFontSize: number(27) } : {})
  } };
}
