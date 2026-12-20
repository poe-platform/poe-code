import { docxEmbeddedFont, docxFitWidth, docxPdfFont } from "./docx-pdf-font.js";
import { docxRunWidth } from "./docx-run-size.js";
import type { DocxFontFamily } from "./docx-run-font.js";

/** Space adjustments use adjacent positions on Writer's 1/120 point layout grid. */
export function docxJustifiedSpaces(size: number, bold: boolean, italic: boolean, family: DocxFontFamily | undefined, origin?: number) {
  let layout = 0, previousLayout = 0, previousWidth = 0, expansion = 0;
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
      // Add expansion on the layout grid before converting absolute positions
      // to PDF1 device units. PDFWriter subtracts those doubles in font units;
      // changing that order changes negative half-unit truncation ties.
      const beforeAdvance = (Math.round(layout * 120) - Math.round(previousLayout * 120)) / 120;
      const before = -Math.trunc((origin === undefined ? (previousWidth - beforeAdvance - beforeTwips / 20) * 1000 / size
        : previousWidth * 1000 / size - ((origin * 10 + (Math.round(layout * 120) + expansion + beforeTwips * 6) / 12)
          - (origin * 10 + (Math.round(previousLayout * 120) + expansion) / 12)) * (1000 / (size * 10))) + 0.5) * size / 1000;
      expansion += beforeTwips * 6;
      append(" ");
      const afterAdvance = (Math.round(layout * 120) - Math.round(previousLayout * 120)) / 120;
      const after = -Math.trunc((origin === undefined ? (previousWidth - afterAdvance - afterTwips / 20) * 1000 / size
        : previousWidth * 1000 / size - ((origin * 10 + (Math.round(layout * 120) + expansion + afterTwips * 6) / 12)
          - (origin * 10 + (Math.round(previousLayout * 120) + expansion) / 12)) * (1000 / (size * 10))) + 0.5) * size / 1000;
      expansion += afterTwips * 6;
      return [before, after];
    }
  };
}
