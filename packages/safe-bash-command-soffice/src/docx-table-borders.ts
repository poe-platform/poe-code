export const docxTableEdges = ["top", "left", "bottom", "right", "insideH", "insideV"] as const;
export type DocxTableBorders = Partial<Record<typeof docxTableEdges[number], {width: number; color: string} | undefined>>;

export function docxTableBorder(style: string | undefined, size: string | undefined, color: string | undefined): {width: number; color: string} | undefined {
  if (style === "nil" || style === "none") return undefined;
  if (style !== "single") throw new Error("Unsupported DOCX table border style");
  const width = size === undefined ? 4 : Number(size);
  if (size !== undefined && (!size || size.length > 64 || [...size].some(char => char < "0" || char > "9")) || !Number.isInteger(width) || width < 2 || width > 96)
    throw new Error("Invalid DOCX table border size");
  if (color === undefined || color === "auto") color = "000000";
  if (color.length !== 6 || [...color].some(char => !"0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid DOCX table border color");
  return {width: width / 8, color};
}

/** Draw shared horizontal borders after the lower row fill, once per boundary. */
export function* docxTableBorderLines(borders: DocxTableBorders, left: number, top: number, width: number, height: number, columns: number, first: boolean, last: boolean, columnWidths?: readonly number[]) {
  const right = left + width, bottom = top - height;
  const line = (edge: typeof docxTableEdges[number], x1: number, y1: number, x2: number, y2: number) => {
    const border = borders[edge];
    if (!border) return undefined;
    return {x1, y1, x2, y2, strokeWidth: border.width, stroke: {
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
