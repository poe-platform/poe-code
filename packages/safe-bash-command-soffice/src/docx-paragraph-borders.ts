import { docxTableBorder } from "./docx-table-borders.js";

export interface DocxParagraphBorder { width: number; color: string; space: number }

export function docxParagraphBorder(style: string | undefined, size: string | undefined, color: string | undefined, space: string | undefined): DocxParagraphBorder | undefined {
  if (style !== "single" && style !== "none" && style !== "nil") throw new Error("Unsupported DOCX paragraph border style");
  const border = docxTableBorder(style, size, color);
  if (!border) return undefined;
  if (space !== undefined && (!space || space.length > 2 || [...space].some(char => char < "0" || char > "9") || Number(space) > 31))
    throw new Error("Invalid DOCX paragraph border space");
  return {width: border.width, color: border.color, space: Number(space ?? 0)};
}
