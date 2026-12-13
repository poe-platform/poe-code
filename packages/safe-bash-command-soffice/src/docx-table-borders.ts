export const docxTableEdges = ["top", "left", "bottom", "right", "insideH", "insideV"] as const;
export type DocxTableBorders = Partial<Record<typeof docxTableEdges[number], {width: number; color: string; style?: "dashed"} | undefined>>;

export function docxTableBorder(style: string | undefined, size: string | undefined, color: string | undefined): {width: number; color: string; style?: "dashed"} | undefined {
  if (style === "nil" || style === "none") return undefined;
  if (style !== "single" && style !== "dashed") throw new Error("Unsupported DOCX table border style");
  const width = size === undefined ? 4 : Number(size);
  if (size !== undefined && (!size || size.length > 64 || [...size].some(char => char < "0" || char > "9")) || !Number.isInteger(width) || width < 2 || width > 96)
    throw new Error("Invalid DOCX table border size");
  if (color === undefined || color === "auto") color = "000000";
  if (color.length !== 6 || [...color].some(char => !"0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid DOCX table border color");
  return {width: width / 8, color, ...(style === "dashed" ? {style} : {})};
}

/** Draw shared horizontal borders after the lower row fill, once per boundary. */
export function* docxTableBorderLines(borders: DocxTableBorders, left: number, top: number, width: number, height: number, columns: number, first: boolean, last: boolean, columnWidths?: readonly number[], pageTop = top) {
  const right = left + width, bottom = top - height;
  const line = (edge: typeof docxTableEdges[number], x1: number, y1: number, x2: number, y2: number) => {
    const border = borders[edge];
    if (!border) return undefined;
    // Horizontal borders begin at the boundary; PDF strokes are centered.
    if (y1 === y2) { y1 -= border.width / 2; y2 = y1; }
    let dashPhase = 0;
    if (border.style === "dashed") {
      if (y1 === y2) {
        // Horizontal strokes sit below the boundary; inner junctions stop at the side strokes.
        const inset = edge === "insideH" ? 1 : -1;
        x1 += inset * (borders.left?.width ?? 0) / 2;
        x2 -= inset * (borders.right?.width ?? 0) / 2;
      } else {
        // Continue downward across row segments without restarting the dash pattern.
        const startInset = edge === "insideV" ? borders.top?.width ?? 0 : 0;
        y1 = top - (first ? startInset : 0);
        y2 = bottom - (last && edge !== "insideV" ? borders.bottom?.width ?? 0 : 0);
        dashPhase = (pageTop - startInset - y1) % 10.5;
      }
    }
    return {x1, y1, x2, y2, dashPhase, strokeWidth: border.width, style: border.style, stroke: {
      r: parseInt(border.color.slice(0, 2), 16) / 255,
      g: parseInt(border.color.slice(2, 4), 16) / 255,
      b: parseInt(border.color.slice(4, 6), 16) / 255
    }};
  };
  const horizontal = [line(first ? "top" : "insideH", left, top, right, top),
    last ? line("bottom", left, bottom, right, bottom) : undefined];
  for (const stroke of horizontal) if (stroke) yield stroke;
  let x = left;
  for (let column = 0; column <= columns; column++) {
    const stroke = line(column === 0 ? "left" : column === columns ? "right" : "insideV", x, bottom, x, top);
    if (stroke) yield stroke;
    x += columnWidths?.[column] ?? width / columns;
  }
}
