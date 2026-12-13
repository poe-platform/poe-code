import { docxTableBorder } from "./docx-table-borders.js";

export const docxPageEdges = ["top", "left", "bottom", "right"] as const;
export type DocxPageBorders = Partial<Record<typeof docxPageEdges[number], {width: number; color: string; space: number}>> & {offsetFrom?: "page" | "text"; bounds?: Record<typeof docxPageEdges[number], number>};

export function validateDocxPageBorders(offset: string | undefined, display: string | undefined): "page" | "text" {
  if ((offset !== undefined && offset !== "page" && offset !== "text") || (display !== undefined && display !== "allPages"))
    throw new Error("Unsupported DOCX page border positioning or display");
  return offset ?? "text";
}

export function docxPageBorder(style: string | undefined, size: string | undefined, color: string | undefined, space: string | undefined) {
  const border = docxTableBorder(style, size, color);
  if (!border) return undefined;
  if (space !== undefined && (!space || space.length > 2 || [...space].some(char => char < "0" || char > "9") || Number(space) > 31))
    throw new Error("Invalid DOCX page border space");
  return {...border, space: Number(space ?? 0)};
}

export function* docxPageBorderLines(borders: DocxPageBorders | undefined, width: number, height: number, margins?: Record<typeof docxPageEdges[number], number>) {
  if (!borders) return;
  // An unbordered edge keeps its body margin; present edges retain their page inset.
  let left = borders.bounds?.left ?? borders.left?.space ?? margins?.left ?? 54, right = width - (borders.bounds?.right ?? borders.right?.space ?? margins?.right ?? 54);
  let bottom = borders.bounds?.bottom ?? borders.bottom?.space ?? margins?.bottom ?? 54, top = height - (borders.bounds?.top ?? borders.top?.space ?? margins?.top ?? 72);
  if (borders.offsetFrom === "text") {
    // Text-relative borders extend outward from the body by spacing plus their
    // full thickness; the existing line placement then uses the stroke center.
    left = (margins?.left ?? 54) - (borders.left ? borders.left.space + borders.left.width : 0);
    right = width - (margins?.right ?? 54) + (borders.right ? borders.right.space + borders.right.width : 0);
    bottom = (margins?.bottom ?? 54) - (borders.bottom ? borders.bottom.space + borders.bottom.width : 0);
    top = height - (margins?.top ?? 72) + (borders.top ? borders.top.space + borders.top.width : 0);
  }
  for (const edge of docxPageEdges) {
    const border = borders[edge];
    if (!border) continue;
    const horizontal = edge === "top" || edge === "bottom";
    const x = edge === "left" ? left + border.width / 2 : right - border.width / 2;
    const y = edge === "top" ? top - border.width / 2 : bottom + border.width / 2;
    yield {
      x1: horizontal ? left : x, x2: horizontal ? right : x,
      y1: horizontal ? y : bottom + (borders.bounds ? 0 : borders.bottom?.width ?? 0),
      y2: horizontal ? y : top - (borders.bounds ? 0 : borders.top?.width ?? 0),
      strokeWidth: border.width,
      stroke: {r: parseInt(border.color.slice(0, 2), 16) / 255, g: parseInt(border.color.slice(2, 4), 16) / 255, b: parseInt(border.color.slice(4, 6), 16) / 255}
    };
  }
}
