import { docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import { encodeWinAnsiChar, measureStandard14TextWidth } from "@poe-code/pdf-ast";

/** Word stores direct run sizes in half points, from 0.5 to 819 points. */
export function docxRunSize(value: string): number {
  const halfPoints = Number(value);
  if (!value || [...value].some(char => char < "0" || char > "9") || !Number.isInteger(halfPoints) || halfPoints < 1 || halfPoints > 1638)
    throw new Error("Invalid DOCX run size");
  return halfPoints / 2;
}

/** Match the PDF writer's selected standard/Unicode font selection and advances. */
export function docxRunWidth(character: string, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily): number {
  return character.codePointAt(0)! >= 0xa0 && encodeWinAnsiChar(character) === 63 ? size
    : measureStandard14TextWidth(character, docxFontName(family, bold, italic), size);
}
