import fontkit, { type Font } from "@pdf-lib/fontkit";
import type { DocxFontFamily } from "./docx-run-font.js";
import { docxEmbeddedFont } from "./docx-pdf-font.js";

const fonts = new Map<string, Font>();
/** Pair adjustment in ems, shared by paragraph/slide measurement and PDF drawing.
 * Only two characters enter the shaping engine; document text stays backed. */
export function runKerning(left: string, right: string, bold: boolean, italic: boolean, family: DocxFontFamily = "Helvetica"): number {
  if (!left || !right) return 0;
  const style = bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular";
  const key = family + style;
  let font = fonts.get(key);
  if (!font) { font = fontkit.create(docxEmbeddedFont(style, family === "Times-Roman" ? "Times New Roman" : family).bytes) as Font; fonts.set(key, font); }
  return fontPairKerning(font, left, right);
}

export function fontPairKerning(font: Font, left: string, right: string): number {
  if (!left || !right) return 0;
  const run = font.layout(left + right, {kern: true, liga: false, clig: false});
  return run.positions.reduce((sum, position, index) => sum + position.xAdvance - run.glyphs[index]!.advanceWidth, 0) / font.unitsPerEm;
}

interface KerningStyle {
  markerAdvance?: number | undefined;
  autoKerning?: boolean | undefined;
  spaceExpansion?: number | undefined;
  baselineRise?: number | undefined;
}

/** Pair advance belongs to the preceding run; paint changes do not end its context. */
export function continuesRunKerning(left: KerningStyle | undefined, right: KerningStyle | undefined): boolean {
  return !!left?.autoKerning && !!right && !left.spaceExpansion && !right.spaceExpansion
    && left.baselineRise === right.baselineRise
    && (left.markerAdvance === undefined) === (right.markerAdvance === undefined);
}
