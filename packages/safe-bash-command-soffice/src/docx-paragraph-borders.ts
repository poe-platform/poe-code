import { docxTableBorder } from "./docx-table-borders.js";

export interface DocxParagraphBorder { width: number; color: string; space: number; style?: "dashed" | undefined }

export function docxParagraphBorder(style: string | undefined, size: string | undefined, color: string | undefined, space: string | undefined): DocxParagraphBorder | undefined {
  const border = docxTableBorder(style, size, color);
  if (!border) return undefined;
  if (space !== undefined && (!space || space.length > 2 || [...space].some(char => char < "0" || char > "9") || Number(space) > 31))
    throw new Error("Invalid DOCX paragraph border space");
  return {...border, space: Number(space ?? 0)};
}
