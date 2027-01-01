import type { GlyphOutline, GlyphPoint } from "./font.js";
import { pages } from "./unicode-data.js";

// Records are 33 bytes (44 base64 characters), so a lookup decodes one glyph.
export function unicodeOutline(codePoint: number): GlyphOutline | undefined {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return;
  const symbol = String.fromCodePoint(codePoint);
  const empty = /[\p{Default_Ignorable_Code_Point}\p{Zs}]/u.test(symbol);
  const page = pages[codePoint >> 7];
  const offset = (codePoint & 127) * 44;
  const data = page && !empty ? atob(page.slice(offset, offset + 44)) : "";
  const width = data.charCodeAt(0);
  if (!width && !empty) return;
  const advanceWidth = /[\p{M}\p{Default_Ignorable_Code_Point}]/u.test(symbol) ? 0 :
    empty ? (codePoint === 0x3000 || codePoint === 0x2003 ? 1000 : 300) : width * 62.5;
  const contours: GlyphPoint[][] = [];
  for (let row = 0, i = 1; i < data.length && row < 16; row++) {
    const bits = width === 16 ? data.charCodeAt(i++) * 256 + data.charCodeAt(i++) : data.charCodeAt(i++);
    for (let col = 0; col < width;) {
      const start = col;
      while (col < width && (bits & (1 << (width - col - 1)))) col++;
      if (col > start) {
        const x = start * 62.5, right = col * 62.5, y = (14 - row) * 62.5;
        contours.push([{ x, y, onCurve: true }, { x: right, y, onCurve: true },
          { x: right, y: y - 62.5, onCurve: true }, { x, y: y - 62.5, onCurve: true }]);
      }
      col++;
    }
  }
  return { codePoint, advanceWidth, leftSideBearing: 0, xMin: 0, yMin: -125,
    xMax: empty ? 0 : width * 62.5, yMax: 875, contours };
}
