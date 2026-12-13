import type { OdpCellBorders } from "./odp-cell-borders.js";

export const docxTableEdges = ["top", "left", "bottom", "right", "insideH", "insideV"] as const;
export type DocxTableBorders = Partial<Record<typeof docxTableEdges[number], ReturnType<typeof docxTableBorder>>>;

export function docxTableBorder(style: string | undefined, size: string | undefined, color: string | undefined): {style: "single" | "dotted" | "dashed" | "dotDotDash" | "dotDash" | "dashSmallGap" | "double"; width: number; color: string} | undefined {
  if (style === "nil" || style === "none") return undefined;
  if (style !== "thick" && style !== "single" && style !== "dotted" && style !== "dashed" && style !== "dotDotDash" && style !== "dotDash" && style !== "double" && style !== "dashSmallGap") throw new Error("Unsupported DOCX table border style");
  const width = size === undefined ? 4 : Number(size);
  if (size !== undefined && (!size || size.length > 64 || [...size].some(char => char < "0" || char > "9")) || !Number.isInteger(width) || width < 2 || width > 96)
    throw new Error("Invalid DOCX table border size");
  if (color === undefined || color === "auto") color = "000000";
  if (color.length !== 6 || [...color].some(char => !"0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid DOCX table border color");
  // Thick is solid at twice sz; resolve its width for both paint and cell clearance.
  // Double reserves both components and their gap; sz measures one component.
  return {style: style === "thick" ? "single" : style, width: style === "dashSmallGap" ? Math.max(1, width / 8) : width / 8 * (style === "double" ? 3 : style === "thick" ? 2 : 1), color};
}

/** Direct cell edges override table defaults; equal widths favor the lower/right cell. */
export function resolveDocxTableBorder(fallback: DocxTableBorders["top"], a: OdpCellBorders["top"], b?: OdpCellBorders["top"]): OdpCellBorders["top"] {
  return a !== undefined || b !== undefined ? a && (!b || a.width >= b.width) ? a : b ?? null : fallback;
}

/** Draw shared horizontal borders after the lower row fill, once per boundary. */
export function* docxTableBorderLines(borders: DocxTableBorders, left: number, top: number, width: number, height: number, columns: number, first: boolean, last: boolean, columnWidths?: readonly number[], pageTop = top, cells?: readonly OdpCellBorders[], above?: readonly OdpCellBorders[], bidiVisual = false) {
  if (bidiVisual) {
    columnWidths = columnWidths?.slice().reverse();
    cells = cells?.slice().reverse();
    above = above?.slice().reverse();
  }
  const right = left + width, bottom = top - height;
  const line = (edge: typeof docxTableEdges[number], x1: number, y1: number, x2: number, y2: number, phase = 0, border: OdpCellBorders["top"] = borders[edge]) => {
    if (!border) return undefined;
    return {x1, y1, x2, y2, style: border.style, strokeWidth: border.style === "double" ? border.width / 3 : border.width, dashArray: border.style === "dotDotDash" ? [8, 2.5, 2.5, 2.5, 2.5, 2.5] : border.style === "dotted" ? [0.5, 1] : border.style === "dashed" ? [8, 2.5] : border.style === "dotDash" ? [8, 2.5, 2.5, 2.5] : border.style === "dashSmallGap" ? [3, 1] : [], dashPhase: border.style === "dotDotDash" ? phase % 20.5 : border.style === "dotted" ? phase % 1.5 : border.style === "dashed" ? phase % 10.5 : border.style === "dotDash" ? phase % 15.5 : border.style === "dashSmallGap" ? phase % 4 : 0, stroke: {
      r: parseInt(border.color.slice(0, 2), 16) / 255,
      g: parseInt(border.color.slice(2, 4), 16) / 255,
      b: parseInt(border.color.slice(4, 6), 16) / 255
    }};
  };
  if (cells?.some(cell => Object.keys(cell).length) || above?.some(cell => Object.keys(cell).length)) {
    if (Object.values(borders).some(border => border?.style === "double")) throw new Error("Unsupported DOCX double table border with cell overrides");
    const xs = [left];
    for (let column = 0; column < columns; column++) xs.push(xs[column]! + (columnWidths?.[column] ?? width / columns));
    const sides = Array.from({length: columns + 1}, (_, column) => resolveDocxTableBorder(borders[column === 0 ? "left" : column === columns ? "right" : "insideV"], cells?.[column]?.left, cells?.[column - 1]?.right));
    const upper = Array.from({length: columns}, (_, column) => resolveDocxTableBorder(borders[first ? "top" : "insideH"], cells?.[column]?.top, first ? undefined : above?.[column]?.bottom));
    const lower = Array.from({length: columns}, (_, column) => resolveDocxTableBorder(borders[last ? "bottom" : "insideH"], cells?.[column]?.bottom));
    for (const bottomEdge of last ? [false, true] : [false]) {
      const edge = bottomEdge ? "bottom" : first ? "top" : "insideH";
      const resolved = bottomEdge ? lower : upper;
      for (let column = 0; column < columns;) {
        const border = resolved[column];
        if (!border) { column++; continue; }
        let end = column + 1;
        while (end < columns && resolved[end]?.width === border.width && resolved[end]?.color === border.color && resolved[end]?.style === border.style) end++;
        const y = (bottomEdge ? bottom : top) - border.width / 2;
        const stroke = line(edge, xs[column]! - (sides[column]?.width ?? 0) / 2, y, xs[end]! + (sides[end]?.width ?? 0) / 2, y, 0, border);
        if (stroke) yield stroke;
        column = end;
      }
    }
    for (let column = 0; column <= columns; column++) {
      const edge = column === 0 ? "left" : column === columns ? "right" : "insideV";
      const border = sides[column];
      // Pass null explicitly so a cleared edge cannot regain its table default.
      const outer = column === 0 || column === columns;
      const start = top - (outer ? 0 : Math.max(upper[column - 1]?.width ?? 0, upper[column]?.width ?? 0));
      const end = bottom - (outer && last ? Math.max(lower[column - 1]?.width ?? 0, lower[column]?.width ?? 0) : 0);
      const stroke = line(edge, xs[column]!, start, xs[column]!, end, pageTop - start, border ?? null);
      if (stroke) yield stroke;
    }
    return;
  }
  // Exterior horizontals cover side junctions; shared horizontals stop at them.
  const leftHalf = (borders.left?.width ?? 0) / 2, rightHalf = (borders.right?.width ?? 0) / 2;
  const vertical = (column: number) => borders[column === 0 ? "left" : column === columns ? "right" : "insideV"];
  for (const edge of [first ? "top" : "insideH", ...(last ? ["bottom" as const] : [])] as const) {
    const border = borders[edge], y = edge === "bottom" ? bottom : top;
    if (!border) continue;
    if (border.style !== "double") {
      const ordinate = y - border.width / 2, outer = edge !== "insideH";
      yield line(edge, left + (outer ? -leftHalf : leftHalf), ordinate, right + (outer ? rightHalf : -rightHalf), ordinate)!;
      continue;
    }
    const component = border.width / 3;
    // Inner bands meet the adjoining component, leaving its central gap open.
    // At a T junction the outer vertical border continues past the shared row.
    const inset = (border: DocxTableBorders["left"], outside: boolean) => border?.style === "double"
      ? border.width * (edge === "insideH" && outside ? 7 : 1) / 6 : (border?.width ?? 0) / 2;
    for (const band of [0, 1]) {
      const outer = edge === "top" && band === 0 || edge === "bottom" && band === 1;
      const ordinate = y - component * (0.5 + band * 2);
      if (outer) {
        yield line(edge, left - leftHalf, ordinate, right + rightHalf, ordinate)!;
        continue;
      }
      let x = left;
      for (let column = 0; column < columns; column++) {
        const next = x + (columnWidths?.[column] ?? width / columns);
        const x1 = x + inset(vertical(column), column === 0), x2 = next - inset(vertical(column + 1), column + 1 === columns);
        if (x2 > x1) yield line(edge, x1, ordinate, x2, ordinate)!;
        x = next;
      }
    }
  }
  let x = left;
  for (let column = 0; column <= columns; column++) {
    const edge = column === 0 ? "left" : column === columns ? "right" : "insideV", border = borders[edge];
    if (border?.style === "double") {
      const above = borders[first ? "top" : "insideH"], below = borders[last ? "bottom" : "insideH"];
      for (const side of [-1, 1]) {
        const outer = column === 0 && side === -1 || column === columns && side === 1;
        const abscissa = x + side * border.width / 3;
        const start = above?.style === "double" ? above.width * (outer ? 0 : first && edge === "insideV" ? 5 : 2) / 3 : (above?.width ?? 0) / 2;
        const end = below?.style === "double" ? below.width * (outer ? 1 : edge === "insideV" ? -2 / 3 : 1 / 3) : -(below?.width ?? 0) / 2;
        // Paint the previous row's short continuation after this row's fill.
        // Splitting at the row boundary avoids painting shared segments twice.
        if (!first && !outer && above?.style === "double")
          yield line(edge, abscissa, top - above.width / 3, abscissa, top)!;
        const y1 = last ? bottom - end : bottom, y2 = top - start;
        if (y2 > y1) yield line(edge, abscissa, y1, abscissa, y2)!;
      }
    } else {
      const outer = column === 0 || column === columns;
      // Inner verticals meet the inside of the outer horizontal strokes. Keep
      // phase measured from the first row on this page when splitting a side.
      const start = top - (first && !outer ? borders.top?.width ?? 0 : 0);
      const end = bottom - (last && outer ? borders.bottom?.width ?? 0 : 0);
      const origin = pageTop - (outer ? 0 : borders.top?.width ?? 0);
      if (start > end) {
        const stroke = line(edge, x, start, x, end, origin - start);
        if (stroke) yield stroke;
      }
    }
    x += columnWidths?.[column] ?? width / columns;
  }
}
