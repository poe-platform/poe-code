import { docxFontHeight, docxParagraphAscent } from "./docx-font-height.js";
import { docxFitWidth } from "./docx-pdf-font.js";
import { runKerning } from "./pptx-kerning.js";
import { docxFitSpacing } from "./docx-run-size.js";
import type { DocBlock } from "./html.js";

type RotationStyle = Partial<Pick<NonNullable<DocBlock["styles"]>[number], "size" | "bold" | "italic" | "fontFamily" | "horizontalScale" | "characterSpacing" | "autoKerning">>;

export function docxRotationAdvance(text: string, style: RotationStyle): number {
  const size = style.size ?? 11;
  let width = docxFitWidth(text, size, !!style.bold, !!style.italic, style.fontFamily), previous = "", count = 0;
  for (const character of text) {
    if (style.autoKerning) width += runKerning(previous, character, !!style.bold, !!style.italic, style.fontFamily) * size;
    previous = character; count++;
  }
  return width * (style.horizontalScale ?? 100) / 100 + count * docxFitSpacing(style.characterSpacing, size);
}

/** Writer centers the swapped line box on the original ascent band in twips. */
export function docxRotationMetrics(advance: number, style: RotationStyle) {
  const size = style.size ?? 11;
  const width = Math.round(docxFontHeight(size, style.bold, style.italic, style.fontFamily) * 20) / 20;
  const fontAscent = docxParagraphAscent(size, style.bold, style.italic, style.fontFamily);
  const height = Math.round(advance * 20) / 20;
  const ascent = Math.min(height, Math.max(0, fontAscent + Math.trunc((height - width) * 20 / 2) / 20));
  return {width, fontAscent, ascent, descent: height - ascent};
}

/** Text-node boundaries and XML whitespace flags do not split a rotated portion. */
export function sameRotatedRun<T extends {rotation?: boolean | 270 | undefined}>(a: T, b: T): boolean {
  return !!a.rotation && !!b.rotation && (Object.keys({...a, ...b}) as (keyof T)[]).every(key =>
    key === "start" || key === "length" || key === "end" || key === "preserveSpace" || a[key] === b[key]);
}
