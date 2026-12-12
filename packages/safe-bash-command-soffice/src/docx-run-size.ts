import { docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import { runKerning } from "./pptx-kerning.js";
import { docxPdfFont } from "./docx-pdf-font.js";
import { measureStandard14TextWidth } from "@poe-code/pdf-ast";

/** Word stores direct run sizes in half points, from 0.5 to 819 points. */
export function docxRunSize(value: string): number {
  const halfPoints = Number(value);
  if (!value || [...value].some(char => char < "0" || char > "9") || !Number.isInteger(halfPoints) || halfPoints < 1 || halfPoints > 1638)
    throw new Error("Invalid DOCX run size");
  return halfPoints / 2;
}

/** Direct Word baseline offsets are signed half points. */
export function docxRunPosition(value: string): number {
  const digits = value.startsWith("-") || value.startsWith("+") ? value.slice(1) : value;
  const position = Number(value);
  if (!digits || [...digits].some(char => char < "0" || char > "9") || !Number.isInteger(position) || Math.abs(position) > 2147483647)
    throw new Error("Invalid DOCX run position");
  return position;
}

/** Match the PDF writer's selected standard/Unicode font selection and advances. */
export function docxRunWidth(character: string, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily, autoKerning = false): number {
  if (!character) return 0;
  if (autoKerning) {
    let width = 0, previous = "";
    for (const char of character) {
      width += docxRunWidth(char, size, bold, italic, family) + runKerning(previous, char, bold, italic, family) * size;
      previous = char;
    }
    return width;
  }
  const font = docxPdfFont(character, bold, italic, family);
  return font === "cjk" ? size : font === "standard" ? measureStandard14TextWidth(character, docxFontName(family, bold, italic), size)
    : font.measureTextWidth(character, size);
}
