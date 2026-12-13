import type { OdpCellBorders } from "./odp-cell-borders.js";

export const docxTableEdges = ["top", "left", "bottom", "right", "insideH", "insideV"] as const;
// Row exceptions retain the initial outer widths used by Writer's interior joins.
export type DocxTableBorders = Partial<Record<typeof docxTableEdges[number], ReturnType<typeof docxTableBorder>>> & {rowExceptions?: {left: number; right: number}};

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

/** Cell overrides replace defaults before the two neighboring edges compete. */
export function resolveDocxTableBorder(fallback: DocxTableBorders["top"], a: OdpCellBorders["top"], b?: OdpCellBorders["top"], shared = false): OdpCellBorders["top"] {
  if (a === undefined && b === undefined) return fallback;
  if (shared) {
    if (a === undefined) a = fallback;
    if (b === undefined) b = fallback;
  }
  if (!a) return b ?? null;
  if (!b) return a;
  // Writer's Word-table conflict weights use drawing-model widths. Dotted
  // and dashed have constant weight, so even a thin solid neighbor wins.
  const weight = (border: NonNullable<OdpCellBorders["top"]>) => border.style === "dotted" || border.style === "dashed" ? 1
    : border.width * 2540 / 72 * (border.style === "double" ? 3 : border.style === "dotDash" ? 8 : border.style === "dotDotDash" ? 9 : border.style === "dashSmallGap" ? 22 : 1);
  const difference = weight(a) - weight(b);
  return difference > 0 || difference === 0 && a.width >= b.width ? a : b;
}

/** Draw shared horizontal borders after the lower row fill, once per boundary. */
export function* docxTableBorderLines(borders: DocxTableBorders, left: number, top: number, width: number, height: number, columns: number, first: boolean, last: boolean, columnWidths?: readonly number[], origins: number[] = [], cells?: readonly OdpCellBorders[], above?: readonly OdpCellBorders[], bidiVisual = false, below?: readonly OdpCellBorders[]) {
  if (bidiVisual) {
    columnWidths = columnWidths?.slice().reverse();
    cells = cells?.slice().reverse();
    above = above?.slice().reverse();
    below = below?.slice().reverse();
  }
  if (first) origins.length = 0;
  const bottom = top - height;
  const line = (edge: typeof docxTableEdges[number], x1: number, y1: number, x2: number, y2: number, phase = 0, border: OdpCellBorders["top"] = borders[edge]) => {
    if (!border) return undefined;
    return {x1, y1, x2, y2, style: border.style, strokeWidth: border.style === "double" ? border.width / 3 : border.width, dashArray: border.style === "dotDotDash" ? [8, 2.5, 2.5, 2.5, 2.5, 2.5] : border.style === "dotted" ? [0.5, 1] : border.style === "dashed" ? [8, 2.5] : border.style === "dotDash" ? [8, 2.5, 2.5, 2.5] : border.style === "dashSmallGap" ? [3, 1] : [], dashPhase: border.style === "dotDotDash" ? phase % 20.5 : border.style === "dotted" ? phase % 1.5 : border.style === "dashed" ? phase % 10.5 : border.style === "dotDash" ? phase % 15.5 : border.style === "dashSmallGap" ? phase % 4 : 0, stroke: {
      r: parseInt(border.color.slice(0, 2), 16) / 255,
      g: parseInt(border.color.slice(2, 4), 16) / 255,
      b: parseInt(border.color.slice(4, 6), 16) / 255
    }};
  };
  const overrides = cells?.some(cell => Object.keys(cell).length) || above?.some(cell => Object.keys(cell).length);
  const xs = [left];
  for (let column = 0; column < columns; column++) xs.push(xs[column]! + (columnWidths?.[column] ?? width / columns));
  const sides = Array.from({length: columns + 1}, (_, column) => resolveDocxTableBorder(borders[column === 0 ? "left" : column === columns ? "right" : "insideV"], cells?.[column]?.left, cells?.[column - 1]?.right, column > 0 && column < columns));
  const upper = Array.from({length: columns}, (_, column) => resolveDocxTableBorder(borders[first ? "top" : "insideH"], cells?.[column]?.top, first ? undefined : above?.[column]?.bottom, !first));
  const lower = Array.from({length: columns}, (_, column) => resolveDocxTableBorder(borders[last ? "bottom" : "insideH"], cells?.[column]?.bottom, borders.rowExceptions && !last ? below?.[column]?.top : undefined, !!borders.rowExceptions && !last));
  for (const bottomEdge of last ? [false, true] : [false]) {
    const edge = bottomEdge ? "bottom" : first ? "top" : "insideH";
    const resolved = bottomEdge ? lower : upper;
    for (let column = 0; column < columns;) {
      const border = resolved[column];
      if (!border) { column++; continue; }
      let end = column + 1;
      while (end < columns && resolved[end]?.width === border.width && resolved[end]?.color === border.color && resolved[end]?.style === border.style) end++;
      const y = bottomEdge ? bottom : top;
      if (border.style !== "double") {
        const ordinate = y - border.width / 2;
        const joint = (column: number) => {
          // Interior horizontals meet the inside face of the outer verticals.
          if (!borders.rowExceptions || edge !== "insideH") return (sides[column]?.width ?? 0) / 2 * (edge === "insideH" && (!overrides || column === 0 || column === columns) ? -1 : 1);
          // Interior horizontal strokes meet the narrower adjoining vertical edge,
          // measured from the table's initial outer border allocation.
          const previous = resolveDocxTableBorder(borders[column === 0 ? "left" : column === columns ? "right" : "insideV"], above?.[column]?.left, above?.[column - 1]?.right, column > 0 && column < columns);
          const widths = [previous?.width, sides[column]?.width].filter((width): width is number => !!width);
          const half = widths.length ? Math.min(...widths) / 2 : 0;
          if (column === 0 || column === columns) return -Math.abs(borders.rowExceptions[column === 0 ? "left" : "right"] - half);
          return half;
        };
        yield line(edge, xs[column]! - joint(column), ordinate, xs[end]! + joint(end), ordinate, 0, border)!;
      } else {
        const component = border.width / 3;
        const inset = (side: OdpCellBorders["left"], outside: boolean) => side?.style === "double"
          ? side.width * (edge === "insideH" && outside ? 7 : 1) / 6 : (side?.width ?? 0) / 2 * (edge === "insideH" && outside ? 1 : -1);
        for (const band of [0, 1]) {
          const ordinate = y - component * (0.5 + band * 2);
          const outer = edge === "top" && band === 0 || edge === "bottom" && band === 1;
          if (outer) {
            yield line(edge, xs[column]! - (sides[column]?.width ?? 0) / 2, ordinate, xs[end]! + (sides[end]?.width ?? 0) / 2, ordinate, 0, border)!;
            continue;
          }
          for (let part = column; part < end; part++) {
            const x1 = xs[part]! + inset(sides[part], part === 0), x2 = xs[part + 1]! - inset(sides[part + 1], part + 1 === columns);
            if (x2 > x1) yield line(edge, x1, ordinate, x2, ordinate, 0, border)!;
          }
        }
      }
      column = end;
    }
  }
  for (let column = 0; column <= columns; column++) {
    const edge = column === 0 ? "left" : column === columns ? "right" : "insideV";
    const border = sides[column];
    const previous = first ? undefined : resolveDocxTableBorder(borders[edge], above?.[column]?.left, above?.[column - 1]?.right, edge === "insideV");
    const continuing = !!border && !!previous && border.style === previous.style && border.width === previous.width && border.color === previous.color;
    if (border?.style === "double") {
      delete origins[column];
      const above = resolveDocxTableBorder(undefined, upper[column], upper[column - 1]);
      const below = resolveDocxTableBorder(undefined, lower[column], lower[column - 1]);
      for (const side of [-1, 1]) {
        const outer = column === 0 && side === -1 || column === columns && side === 1;
        const x = xs[column]! + side * border.width / 3;
        const adjacent = column + (side === -1 ? -1 : 0);
        // Each band meets the horizontal edge on its own side of a shared boundary.
        const asymmetric = edge === "insideV" && upper[adjacent]?.style !== "double";
        // Only the band facing a double horizontal needs its gap. Its companion
        // continues through the junction when the resolved vertical is unchanged.
        const continuousBand = continuing && (above?.style !== "double" || asymmetric);
        const start = continuousBand ? 0 : above?.style === "double" ? above.width * (outer ? 0 : first && edge === "insideV" ? asymmetric ? 3 : 5 : 2) / 3 : column === 0 || column === columns ? 0 : above?.width ?? 0;
        const end = below?.style === "double" ? edge === "insideV" && lower[adjacent]?.style !== "double"
          ? lower[adjacent] ? lower[adjacent]!.width - below.width : 0
          : below.width * (outer ? 1 : edge === "insideV" ? -2 / 3 : 1 / 3) : column === 0 || column === columns ? below?.width ?? 0 : 0;
        if (!first && !outer && !continuousBand && above?.style === "double")
          yield line(edge, x, top - above.width / 3, x, top, 0, border)!;
        const y1 = last ? bottom - end : bottom, y2 = top - start;
        if (y2 > y1) yield line(edge, x, y1, x, y2, 0, border)!;
      }
      continue;
    }
    // Pass null explicitly so a cleared edge cannot regain its table default.
    const outer = column === 0 || column === columns;
    const start = top - (outer || (!overrides || borders.rowExceptions) && !first || continuing ? 0 : Math.max(upper[column - 1]?.width ?? 0, upper[column]?.width ?? 0));
    const end = bottom - ((outer && last || borders.rowExceptions && !last) ? Math.max(lower[column - 1]?.width ?? 0, lower[column]?.width ?? 0) : 0);
    // Each vertical stroke starts after its first junction trim. Row splits
    // keep that origin so later segments continue the same dash pattern.
    if (!border) delete origins[column];
    const origin = origins[column] ?? start;
    if (start > end) {
      const stroke = line(edge, xs[column]!, start, xs[column]!, end, origin - start, border ?? null);
      if (stroke) { origins[column] = origin; yield stroke; }
    }
  }
}
