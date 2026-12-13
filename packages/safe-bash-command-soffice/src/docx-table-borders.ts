export const docxTableEdges = ["top", "left", "bottom", "right", "insideH", "insideV"] as const;
export type DocxTableBorders = Partial<Record<typeof docxTableEdges[number], ReturnType<typeof docxTableBorder>>>;

export function docxTableBorder(style: string | undefined, size: string | undefined, color: string | undefined): {style: "single" | "dotted" | "dashed"; width: number; color: string} | undefined {
  if (style === "nil" || style === "none") return undefined;
  if (style !== "single" && style !== "dotted" && style !== "dashed") throw new Error("Unsupported DOCX table border style");
  const width = size === undefined ? 4 : Number(size);
  if (size !== undefined && (!size || size.length > 64 || [...size].some(char => char < "0" || char > "9")) || !Number.isInteger(width) || width < 2 || width > 96)
    throw new Error("Invalid DOCX table border size");
  if (color === undefined || color === "auto") color = "000000";
  if (color.length !== 6 || [...color].some(char => !"0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid DOCX table border color");
  return {style, width: width / 8, color};
}

/** Draw shared horizontal borders after the lower row fill, once per boundary. */
export function* docxTableBorderLines(borders: DocxTableBorders, left: number, top: number, width: number, height: number, columns: number, first: boolean, last: boolean, columnWidths?: readonly number[], pageTop = top) {
  const right = left + width, bottom = top - height;
  const line = (edge: typeof docxTableEdges[number], x1: number, y1: number, x2: number, y2: number, phase = 0) => {
    const border = borders[edge];
    if (!border) return undefined;
    return {x1, y1, x2, y2, style: border.style, strokeWidth: border.width, dashArray: border.style === "dotted" ? [0.5, 1] : border.style === "dashed" ? [8, 2.5] : [], dashPhase: border.style === "dotted" ? phase % 1.5 : border.style === "dashed" ? phase % 10.5 : 0, stroke: {
      r: parseInt(border.color.slice(0, 2), 16) / 255,
      g: parseInt(border.color.slice(2, 4), 16) / 255,
      b: parseInt(border.color.slice(4, 6), 16) / 255
    }};
  };
  // Exterior horizontals cover side junctions; shared horizontals stop at them.
  const leftHalf = (borders.left?.width ?? 0) / 2, rightHalf = (borders.right?.width ?? 0) / 2;
  const topEdge = first ? "top" : "insideH", topY = top - (borders[topEdge]?.width ?? 0) / 2;
  const bottomY = bottom - (borders.bottom?.width ?? 0) / 2;
  const horizontal = [line(topEdge, left + (first ? -leftHalf : leftHalf), topY, right + (first ? rightHalf : -rightHalf), topY),
    last ? line("bottom", left - leftHalf, bottomY, right + rightHalf, bottomY) : undefined];
  for (const stroke of horizontal) if (stroke) yield stroke;
  let x = left;
  for (let column = 0; column <= columns; column++) {
    const outer = column === 0 || column === columns;
    // Inner verticals meet the inside of the outer horizontal strokes. Keep
    // phase measured from the first row on this page when splitting a side.
    const start = top - (first && !outer ? borders.top?.width ?? 0 : 0);
    const end = bottom - (last && outer ? borders.bottom?.width ?? 0 : 0);
    const origin = pageTop - (outer ? 0 : borders.top?.width ?? 0);
    if (start > end) {
      const stroke = line(column === 0 ? "left" : column === columns ? "right" : "insideV", x, start, x, end, origin - start);
      if (stroke) yield stroke;
    }
    x += columnWidths?.[column] ?? width / columns;
  }
}
