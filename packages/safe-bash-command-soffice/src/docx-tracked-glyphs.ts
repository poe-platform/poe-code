import { docxEmbeddedFont, docxFitWidth, docxPdfFont, docxTypographicSpaces } from "./docx-pdf-font.js";
import { docxCharacterSpacing, docxFitSpacing, docxPortionTracking, docxRunWidth } from "./docx-run-size.js";
import type { DocxFontFamily } from "./docx-run-font.js";

/** Paint offsets from Writer's layout positions; the portion's layout cursor stays independent. */
export function docxTrackedGlyphs(size: number, bold: boolean, italic: boolean, family: DocxFontFamily | undefined, twips: number, layoutSize?: number, blankMappings = new Map<string, string>(), origin?: number, paintSize = size): (character: string, kerning?: number, expansion?: number) => number {
  const spacing = docxFitSpacing(twips, size), paintedSpacing = docxCharacterSpacing(twips, size);
  // Only the four Courier faces enter this document-scoped map. Layout and
  // rounding remain local to the portion; PDF blank identity survives it.
  const blankFace = family === "Courier" ? docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family).postScriptName : undefined;
  let painted = 0, previousCollision = false;
  let layout = 0, previousLayout = 0, previousWidth = 0, previousPaintWidth = 0, previous = "", offset = 0;
  return (character, kerning = 0, expansion = 0) => {
    const syntheticSpace = family === "Courier" && (character === "\u2002" || character === "\u2003" || character === "\u2004" || character === "\u2006" || character === "\u2009" || character === "\u200a");
    if (blankFace && (character === " " || syntheticSpace) && !blankMappings.has(blankFace)) blankMappings.set(blankFace, character);
    const collision = syntheticSpace && blankMappings.get(blankFace!) !== character;
    if (previous) {
      // Pair advances participate before cumulative rounding; the caller keeps
      // its raw layout cursor, so remove the same pair from the paint offset.
      layout += kerning;
      offset -= kerning;
      painted += previousPaintWidth + docxPortionTracking(previous, character, paintedSpacing) + expansion;
      // Writer's MSO reference device has 6 subunits per twip (8640 DPI).
      // Ordinary glyphs subtract absolute PDF1 positions as doubles. Moving
      // the portion can change a half-unit tie; subtracting grid integers first
      // loses that distinction. Keep explicit tracking/script arithmetic intact.
      const advance = (origin === undefined
        ? (Math.round(layout * 120) - Math.round(previousLayout * 120)) / 12
        : (origin * 10 + Math.round(layout * 120) / 12) - (origin * 10 + Math.round(previousLayout * 120) / 12))
        + (docxPortionTracking(previous, character, spacing) + expansion) * 10;
      // PDFWriter subtracts in font units before converting to a signed integer.
      // Converting the difference instead loses half-unit ties (Caladea 8pt italic).
      // Scale PDF1 device units (720 DPI), as PDFWriter does: using points
      // changes the half-unit boundary for Noto Serif 12pt italic.
      // Fractional ODT heights retain their authored layout grid but scale
      // PDF adjustments by the rounded paint height (nPixelFontHeight).
      // Negative adjustments truncate toward zero, not -infinity.
      const adjustment = Math.trunc(previousWidth * 1000 / size - advance * (1000 / (paintSize * 10)) + 0.5);
      offset += previousWidth * (paintSize / size) - previousPaintWidth - adjustment * paintSize / 1000 - docxPortionTracking(previous, character, paintedSpacing) - expansion;
    }
    // Reusing the blank for another codepoint splits Writer's ActualText run.
    // Its new matrix rounds the cumulative subpixel origin to whole twips;
    // ordinary glyphs and the first blank mapping keep their TJ adjustments.
    if (collision || previousCollision) offset = Math.round(Math.round(layout * 120) / 6) / 20 - painted;
    previousCollision = collision;
    const selected = docxPdfFont(character, bold, italic, family);
    previousLayout = layout;
    previousWidth = docxRunWidth(character, size, bold, italic, family, false, 0, true);
    // Automatic scripts keep their pre-rounded layout cursor while painting at
    // the PDF font size. Only glyph origins use quantized device advances.
    previousPaintWidth = layoutSize === undefined ? previousWidth : docxFitWidth(character, layoutSize, bold, italic, family);
    if (selected === "standard" || syntheticSpace) {
      const font = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family === "Times-Roman" ? "Times New Roman" : family);
      // Synthesized spaces keep the native blank glyph's PDF width, while
      // shaping rounds their requested advance to whole font units.
      layout += (syntheticSpace
        ? Math.round(docxTypographicSpaces.get(character)! * font.unitsPerEm)
        : font.getAdvanceWidthUnits(font.getGlyphId(character.codePointAt(0)!))) * (layoutSize ?? size) / font.unitsPerEm;
      if (syntheticSpace) previousWidth = Math.round(font.getAdvanceWidth1000(32)) * size / 1000;
    } else layout += docxFitWidth(character, layoutSize ?? size, bold, italic, family);
    previous = character;
    return offset;
  };
}

/** Complete glyph portions while a decorated selection keeps its unsplit layout cursor. */
export function docxHardBlankGlyphs(size: number, bold: boolean, italic: boolean, family: DocxFontFamily | undefined, twips: number, blankMappings: Map<string, string>): (character: string) => number {
  const spacing = docxFitSpacing(twips, size), paintedSpacing = docxCharacterSpacing(twips, size);
  let glyphs = docxTrackedGlyphs(size, bold, italic, family, twips, undefined, blankMappings);
  let previous = "", fit = 0, painted = 0, correction = 0;
  return character => {
    if (character === "\u00a0" || previous === "\u00a0") {
      // SwBlankPortion and its adjacent text complete independently in twips.
      // Negative SwKernPortion contributes no width beside the hard blank.
      correction += Math.round(fit * 20 + 1e-9) / 20 - painted;
      fit = painted = 0;
      glyphs = docxTrackedGlyphs(size, bold, italic, family, twips, undefined, blankMappings);
    }
    fit += docxFitWidth(character, size, bold, italic, family) + docxPortionTracking(previous, character, spacing);
    painted += docxRunWidth(character, size, bold, italic, family, false, 0, true) + docxPortionTracking(previous, character, paintedSpacing);
    previous = character;
    return correction + glyphs(character);
  };
}
