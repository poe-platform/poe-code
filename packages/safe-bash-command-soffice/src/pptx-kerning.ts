import fontkit, { type Font } from "@pdf-lib/fontkit";
import type { DocxFontFamily } from "./docx-run-font.js";
import { docxEmbeddedFont } from "./docx-pdf-font.js";

const fonts = new Map<string, Font>();
/** Pair adjustment in ems, shared by retained slide measurement and PDF drawing.
 * Only two characters enter the shaping engine; document text stays backed. */
export function slideKerning(left: string, right: string, bold: boolean, italic: boolean, family: DocxFontFamily = "Helvetica"): number {
  if (!left || !right || family !== "Carlito" && family !== "Helvetica") return 0;
  const style = bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular";
  const key = family + style;
  let font = fonts.get(key);
  if (!font) { font = fontkit.create(docxEmbeddedFont(style, family).bytes) as Font; fonts.set(key, font); }
  return fontPairKerning(font, left, right);
}

export function fontPairKerning(font: Font, left: string, right: string): number {
  if (!left || !right) return 0;
  const run = font.layout(left + right, {kern: true, liga: false, clig: false});
  return run.positions.reduce((sum, position, index) => sum + position.xAdvance - run.glyphs[index]!.advanceWidth, 0) / font.unitsPerEm;
}
