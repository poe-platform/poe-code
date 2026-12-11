import { docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import { docxPdfFont } from "./docx-pdf-font.js";
import { measureStandard14TextWidth } from "@poe-code/pdf-ast";

/** Word stores direct run sizes in half points, from 0.5 to 819 points. */
export function docxRunSize(value: string): number {
  const halfPoints = Number(value);
  if (!value || [...value].some(char => char < "0" || char > "9") || !Number.isInteger(halfPoints) || halfPoints < 1 || halfPoints > 1638)
    throw new Error("Invalid DOCX run size");
  return halfPoints / 2;
}

/** Match the PDF writer's selected standard/Unicode font selection and advances. */
export function docxRunWidth(character: string, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily): number {
  const font = docxPdfFont(character, bold, italic, family);
  return font === "cjk" ? size : font === "standard" ? measureStandard14TextWidth(character, docxFontName(family, bold, italic), size)
    : font.measureTextWidth(character, size);
}
