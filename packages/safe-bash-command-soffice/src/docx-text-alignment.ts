import {docxFontHeight, docxParagraphAscent} from "./docx-font-height.js";
import type {DocxFontFamily} from "./docx-run-font.js";

export const docxTextAlignments = ["auto", "top", "center", "baseline", "bottom"] as const;
export type DocxTextAlignment = typeof docxTextAlignments[number];

/** Align a text portion inside the measured line without changing its font or line box. */
export function docxTextAlignmentRise(alignment: DocxTextAlignment | undefined, ascent: number, descent: number,
  size: number, bold: boolean, italic: boolean, family: DocxFontFamily | undefined, addExternalLeading: boolean): number {
  if (alignment !== "top" && alignment !== "center" && alignment !== "bottom") return 0;
  const portionAscent = docxParagraphAscent(size, bold, italic, family, undefined, addExternalLeading);
  const top = Math.round((ascent - portionAscent) * 20);
  if (alignment === "top") return top / 20;
  const portionDescent = docxFontHeight(size, bold, italic, family, undefined, addExternalLeading) - portionAscent;
  const bottom = Math.round((portionDescent - descent) * 20);
  // Writer centers the portion height with integer division, then adds its ascent.
  return (alignment === "bottom" ? bottom : top - Math.trunc((top - bottom) / 2)) / 20;
}
