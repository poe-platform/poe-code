import { docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import type {DocxDocumentField} from "./docx-body-fields.js";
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

/** Fixed character spacing is signed twips, including an explicit zero reset. */
export function docxRunSpacing(value: string): number {
  const digits = value.startsWith("-") || value.startsWith("+") ? value.slice(1) : value;
  const spacing = Number(value);
  if (!digits || [...digits].some(char => char < "0" || char > "9") || !Number.isInteger(spacing) || spacing < -2147483648 || spacing > 2147483647)
    throw new Error("Invalid DOCX character spacing");
  return spacing;
}

/** Writer accepts horizontal run width percentages from 1 through 600. */
export function docxRunScale(value: string): number {
  const percent = Number(value);
  return Number.isInteger(percent) && percent >= 1 && percent <= 600 ? percent : 100;
}

export function docxFitSpacing(twips: number | undefined, size: number): number {
  // Writer clamps contraction to one sixth of the font height in integer twips.
  return Math.max(twips ?? 0, -Math.trunc(size * 20 / 6)) / 20;
}

export function docxCharacterSpacing(twips: number | undefined, size: number): number {
  const points = docxFitSpacing(twips, size);
  // Writer emits integer PDF text adjustments in thousandths of the font size.
  return Math.trunc(points * 1000 / size) * size / 1000;
}

/** Writer formats each hard blank separately; negative kern has no portion width. */
export function docxPortionTracking(previous: string, character: string, spacing: number): number {
  return spacing < 0 && (!previous || previous === "\u00a0" || character === "\u00a0") ? 0 : spacing;
}

export function docxTextTracking(text: string, spacing: number): number {
  let width = 0, previous = "";
  for (const character of text) {
    width += docxPortionTracking(previous, character, spacing);
    previous = character;
  }
  return width;
}

/** Match the PDF writer's selected standard/Unicode font selection and advances. */
export function docxRunWidth(character: string, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily, autoKerning = false, characterSpacing = 0, bodyPaint = false): number {
  if (!character) return 0;
  if (autoKerning || characterSpacing) {
    let width = 0, previous = "";
    for (const char of character) {
      width += docxRunWidth(char, size, bold, italic, family, false, 0, bodyPaint) + docxCharacterSpacing(characterSpacing, size)
        + (autoKerning ? runKerning(previous, char, bold, italic, family) * size : 0);
      previous = char;
    }
    return width;
  }
  const font = docxPdfFont(character, bold, italic, family, bodyPaint);
  return font === "cjk" ? size : font === "standard" ? measureStandard14TextWidth(character, docxFontName(family, bold, italic), size)
    : font.measureTextWidth(character, size);
}

/** XML text boundaries do not split a portion with identical resolved properties. */
export function sameDocxRunProperties<T extends object>(left: T & {documentField?: DocxDocumentField | undefined} | undefined, right: T & {documentField?: DocxDocumentField | undefined} | undefined): boolean {
  return left === right || !!left && !!right && (Object.keys({...left, ...right}) as (keyof T)[]).every(key =>
    key === "uri" || key === "start" || key === "portionStart" || key === "length" || key === "end" || key === "preserveSpace" || key === "spaceExpansion" || left[key] === right[key]
    // Explicit zero and the default baseline position paint the same portion.
    || (key === "position" || key === "baselineRise") && (left[key] ?? 0) === (right[key] ?? 0)
    // Retained cache runs decode separate objects for the same field portion.
    || key === "documentField" && left.documentField?.id === right.documentField?.id
      && (left.documentField?.name === "user-defined" && right.documentField?.name === "user-defined"
        || left.documentField?.name === "sequence" && right.documentField?.name === "sequence"
          && left.documentField.formulaFromCache && right.documentField.formulaFromCache));
}
