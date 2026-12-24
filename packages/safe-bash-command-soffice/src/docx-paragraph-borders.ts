import { docxTableBorder } from "./docx-table-borders.js";

export interface DocxParagraphBorder { width: number; color: string; space: number; style?: "dotted" | "dashed" | "double" }

export function docxParagraphBorder(style: string | undefined, size: string | undefined, color: string | undefined, space: string | undefined): DocxParagraphBorder | undefined {
  if (style !== "single" && style !== "none" && style !== "nil") throw new Error("Unsupported DOCX paragraph border style");
  const border = docxTableBorder(style, size, color);
  if (!border) return undefined;
  if (space !== undefined && (!space || space.length > 2 || [...space].some(char => char < "0" || char > "9") || Number(space) > 31))
    throw new Error("Invalid DOCX paragraph border space");
  return {width: border.width, color: border.color, space: Number(space ?? 0)};
}

/** Keep whole-twip PDF layout separate from mapped paint precision. */
export function docxParagraphBorderPaint(border: DocxParagraphBorder | undefined) {
  if (!border) return undefined;
  // An explicitly colored HTML hairline has no inner stroke, but keeps
  // its two-twip gap and one-twip outer stroke in paragraph flow.
  if (border.style === "double" && border.width > 0 && border.width <= 0.05)
    return {...border, width: 0.15, strokeWidth: 0.1, strokeOffsets: [-0.1]};
  // Writer's hairline double has one-twip strokes around a two-twip gap.
  // PDF paint rounds those strokes up to its 0.1pt device pixel.
  if (border.style === "double" && border.width > 0 && border.width <= 0.2)
    return {...border, width: 0.2, strokeWidth: 0.1, strokeOffsets: [-0.1, 0.1]};
  // HTML double borders split into two strokes and an equal gap, each rounded
  // to whole twips. Reserve all three parts in paragraph flow.
  const twips = border.style === "double" ? Math.round(border.width * 20 / 3) : Math.floor(border.width * 20);
  const mapped = twips * 0.05, integer = Math.trunc(mapped);
  return {...border, width: twips * (border.style === "double" ? 3 : 1) / 20, strokeWidth: integer + Math.trunc((mapped - integer) * 100000) / 100000,
    strokeOffsets: border.style === "double" ? [-Math.max(0.1, twips / 20), Math.max(0.1, twips / 20)] : [0]};
}
