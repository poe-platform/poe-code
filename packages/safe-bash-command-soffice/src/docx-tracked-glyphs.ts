import { docxEmbeddedFont, docxFitWidth, docxPdfFont } from "./docx-pdf-font.js";
import { docxCharacterSpacing, docxFitSpacing, docxPortionTracking, docxRunWidth } from "./docx-run-size.js";
import type { DocxFontFamily } from "./docx-run-font.js";

/** Paint offsets from Writer's layout positions; the portion's layout cursor stays independent. */
export function docxTrackedGlyphs(size: number, bold: boolean, italic: boolean, family: DocxFontFamily | undefined, twips: number): (character: string) => number {
  const spacing = docxFitSpacing(twips, size), paintedSpacing = docxCharacterSpacing(twips, size);
  let layout = 0, previousLayout = 0, previousWidth = 0, previous = "", offset = 0;
  return character => {
    if (previous) {
      // Writer's MSO reference device has 6 subunits per twip (8640 DPI).
      const advance = (Math.round(layout * 120) - Math.round(previousLayout * 120)) / 120
        + docxPortionTracking(previous, character, spacing);
      // PDFWriter converts nativeWidth - advance + 0.5 to a signed integer.
      // In particular, negative adjustments truncate toward zero, not -infinity.
      const adjustment = Math.trunc((previousWidth - advance) * 1000 / size + 0.5);
      offset -= adjustment * size / 1000 + docxPortionTracking(previous, character, paintedSpacing);
    }
    const selected = docxPdfFont(character, bold, italic, family);
    previousLayout = layout;
    if (selected === "standard") {
      const font = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family);
      layout += font.getAdvanceWidthUnits(font.getGlyphId(character.codePointAt(0)!)) * size / font.unitsPerEm;
    } else layout += docxFitWidth(character, size, bold, italic, family);
    previousWidth = docxRunWidth(character, size, bold, italic, family, false, 0, true);
    previous = character;
    return offset;
  };
}
