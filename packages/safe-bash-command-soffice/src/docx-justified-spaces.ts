import { docxEmbeddedFont, docxFitWidth, docxPdfFont } from "./docx-pdf-font.js";
import { docxRunWidth } from "./docx-run-size.js";
import type { DocxFontFamily } from "./docx-run-font.js";

/** Space adjustments use adjacent positions on Writer's 1/120 point layout grid. */
export function docxJustifiedSpaces(size: number, bold: boolean, italic: boolean, family: DocxFontFamily | undefined) {
  let layout = 0, previousLayout = 0, previousWidth = 0;
  const append = (text: string) => {
    for (const character of text) {
      previousLayout = layout;
      const selected = docxPdfFont(character, bold, italic, family);
      if (selected === "standard") {
        const font = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family);
        layout += font.getAdvanceWidthUnits(font.getGlyphId(character.codePointAt(0)!)) * size / font.unitsPerEm;
      } else layout += docxFitWidth(character, size, bold, italic, family);
      previousWidth = docxRunWidth(character, size, bold, italic, family, false, 0, true);
    }
  };
  return {
    append,
    space(beforeTwips: number, afterTwips: number): [number, number] {
      const beforeAdvance = (Math.round(layout * 120) - Math.round(previousLayout * 120)) / 120;
      const before = -Math.trunc((previousWidth - beforeAdvance - beforeTwips / 20) * 1000 / size + 0.5) * size / 1000;
      append(" ");
      const afterAdvance = (Math.round(layout * 120) - Math.round(previousLayout * 120)) / 120;
      const after = -Math.trunc((previousWidth - afterAdvance - afterTwips / 20) * 1000 / size + 0.5) * size / 1000;
      return [before, after];
    }
  };
}
