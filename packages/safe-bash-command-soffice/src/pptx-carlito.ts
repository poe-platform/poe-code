import fontkit, { type Font } from "@pdf-lib/fontkit";
import { docxEmbeddedFont } from "./docx-pdf-font.js";

const fonts = new Map<string, Font>();
/** Pair adjustment in ems, shared by retained slide measurement and PDF drawing.
 * Only two characters enter the shaping engine; document text stays backed. */
export function carlitoKerning(left: string, right: string, bold: boolean, italic: boolean): number {
  if (!left || !right) return 0;
  const style = bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular";
  let font = fonts.get(style);
  if (!font) { font = fontkit.create(docxEmbeddedFont(style, "Carlito").bytes) as Font; fonts.set(style, font); }
  const run = font.layout(left + right, {kern: true, liga: false, clig: false});
  return run.positions.reduce((sum, position, index) => sum + position.xAdvance - run.glyphs[index]!.advanceWidth, 0) / font.unitsPerEm;
}
