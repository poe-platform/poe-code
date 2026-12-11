import { docxTableBorder } from "./docx-table-borders.js";

export const docxPageEdges = ["top", "left", "bottom", "right"] as const;
export type DocxPageBorders = Partial<Record<typeof docxPageEdges[number], {width: number; color: string; space: number}>>;

export function validateDocxPageBorders(offset: string | undefined, display: string | undefined): void {
  if (offset !== "page" || (display !== undefined && display !== "allPages"))
    throw new Error("Unsupported DOCX page border positioning or display");
}

export function docxPageBorder(style: string | undefined, size: string | undefined, color: string | undefined, space: string | undefined) {
  const border = docxTableBorder(style, size, color);
  if (!border) return undefined;
  if (space !== undefined && (!space || space.length > 2 || [...space].some(char => char < "0" || char > "9") || Number(space) > 31))
    throw new Error("Invalid DOCX page border space");
  return {...border, space: Number(space ?? 0)};
}

export function* docxPageBorderLines(borders: DocxPageBorders | undefined, width: number, height: number) {
  if (!borders) return;
  const left = borders.left?.space ?? 0, right = width - (borders.right?.space ?? 0);
  const bottom = borders.bottom?.space ?? 0, top = height - (borders.top?.space ?? 0);
  for (const edge of docxPageEdges) {
    const border = borders[edge];
    if (!border) continue;
    const horizontal = edge === "top" || edge === "bottom";
    const x = edge === "left" ? left + border.width / 2 : right - border.width / 2;
    const y = edge === "top" ? top - border.width / 2 : bottom + border.width / 2;
    yield {
      x1: horizontal ? left : x, x2: horizontal ? right : x,
      y1: horizontal ? y : bottom + (borders.bottom?.width ?? 0),
      y2: horizontal ? y : top - (borders.top?.width ?? 0),
      strokeWidth: border.width,
      stroke: {r: parseInt(border.color.slice(0, 2), 16) / 255, g: parseInt(border.color.slice(2, 4), 16) / 255, b: parseInt(border.color.slice(4, 6), 16) / 255}
    };
  }
}
