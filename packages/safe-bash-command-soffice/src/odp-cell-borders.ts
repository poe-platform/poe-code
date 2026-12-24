import { odtLength } from "./odt-length.js";
import type { RetainedTable } from "./retained-blocks.js";

export interface Border { width: number; color: string; style?: "single" | "dotted" | "dashed" | "dotDotDash" | "dotDash" | "dashSmallGap" | "double" | "inset" | "outset" | "groove" | "ridge" }
export type OdpCellBorders = Partial<Record<"top" | "right" | "bottom" | "left", Border | null>>;

export function odfBorders(attributes: Map<string, string>, kind: "paragraph" | "page" | "table" | "presentation" | "picture"): OdpCellBorders {
  const result: OdpCellBorders = {};
  for (const edge of ["top", "right", "bottom", "left"] as const) {
    const value = attributes.get(`border-${edge}`) ?? attributes.get("border");
    if (value === undefined) continue;
    if (value === "none" || value === "hidden") { result[edge] = null; continue; }
    const parts = value.split(" ").filter(Boolean);
    const color = parts.find(part => part.startsWith("#")) ?? "#000000";
    const style = parts.find(part => part === "solid" || (kind === "paragraph" || kind === "picture") && (part === "dashed" || part === "double") || kind === "paragraph" && (part === "inset" || part === "outset" || part === "groove" || part === "ridge"));
    const length = parts.find(part => part !== style && !part.startsWith("#"));
    if (!style || color.length !== 7 || ![...color.slice(1)].every(char => "0123456789abcdefABCDEF".includes(char)))
      throw new Error("Unsupported ODF cell border");
    const points = odtLength(length);
    if (points < 0) throw new Error("Invalid ODF cell border width");
    // Impress imports the ODF length into hundredths of a millimetre, then
    // uses that integer as SvxBorderLine twips (LO core d1c9e0e4e1d).
    // Writer rounds each of the three equal double-border bands to twips.
    const width = style === "double" && points > 0 ? Math.max(1, Math.round(Math.round(points * 20) / 3)) * 3 / 20
      : kind === "presentation" ? Math.min(65535, Math.round(points * 2540 / 72)) / 20 : points;
    result[edge] = width ? {width, color: color.slice(1).toLowerCase(), ...(style === "dashed" || style === "double" || style === "inset" || style === "outset" || style === "groove" || style === "ridge" ? {style} : {})} : null;
  }
  return result;
}

function strongest(a: Border | null | undefined, b: Border | null | undefined): Border | undefined {
  return a && (!b || a.width >= b.width) ? a : b ?? undefined;
}
function same(a: Border | undefined, b: Border | undefined): boolean {
  return a?.width === b?.width && a?.color === b?.color;
}
// Border joins use the rounded drawing-model width (hundredths of a mm).
function extension(border: Border | undefined): number {
  return border ? Math.ceil(border.width * 2540 / 72) * 72 / 2540 / 2 : 0;
}
interface Line {x1: number; y1: number; x2: number; y2: number; border: Border}

/** Only the current row and one vertical run per column stay in memory. */
export class OdpTableBorderLines {
  private vertical: (Line | undefined)[] = [];
  constructor(private readonly table: RetainedTable, private readonly signal: AbortSignal) {}
  private async row(row: number): Promise<OdpCellBorders[]> {
    if (row < 0 || row >= this.table.rows) return [];
    const result: OdpCellBorders[] = [];
    const count = await this.table.cells(row);
    for (let cell = 0; cell < count; cell++) {
      this.signal.throwIfAborted();
      const borders = await this.table.cellBorders!(row, cell);
      const span = await this.table.colSpan?.(row, cell) ?? 1;
      if (result.length + span > 63) throw new Error("Unsupported ODP table grid");
      for (let offset = 0; offset < span; offset++) result.push({...borders,
        left: offset ? null : borders.left ?? null, right: offset + 1 < span ? null : borders.right ?? null});
    }
    return result;
  }
  async *rowLines(row: number, left: number, top: number, bottom: number, width: number, first: boolean, last: boolean): AsyncIterable<Line> {
    if (this.table.cellBorderModel === "separating") {
      const count = await this.table.cells(row);
      for (let cell = 0, column = 0; cell < count; cell++) {
        this.signal.throwIfAborted();
        const borders = await this.table.cellBorders!(row, cell);
        const span = await this.table.colSpan?.(row, cell) ?? 1;
        const cellWidth = this.table.columnWidths?.slice(column, column + span).reduce((sum, value) => sum + value, 0) ?? width * span;
        // Writer's inclusive twip rectangle ends one twip before the next cell.
        const right = left + cellWidth - 1 / 20, lower = bottom + 1 / 20;
        for (const side of ["top", "right", "bottom", "left"] as const) {
          const border = borders[side];
          if (!border) continue;
          const horizontal = side === "top" || side === "bottom";
          const x = side === "left" ? left + border.width / 2 : right - border.width / 2;
          const y = side === "top" ? top - border.width / 2 : lower + border.width / 2;
          yield {x1: horizontal ? left : x, y1: horizontal ? y : top,
            x2: horizontal ? right : x, y2: horizontal ? y : lower, border};
        }
        left += cellWidth; column += span;
      }
      return;
    }
    // Writer centers horizontal edges half a border below each row boundary;
    // vertical edges reach from the top boundary through the final border.
    const writer = this.table.cellBorderModel === "collapsing";
    const extend = (border: Border | undefined) => writer ? (border?.width ?? 0) / 2 : extension(border);
    const cells = await this.row(row), above = first ? [] : await this.row(row - 1), below = last ? [] : await this.row(row + 1);
    const xs = [left];
    for (let column = 0; column < cells.length; column++) xs.push(xs[column]! + (this.table.columnWidths?.[column] ?? width));
    const upper = cells.map((cell, column) => strongest(cell.top, above[column]?.bottom));
    const lower = cells.map((cell, column) => strongest(cell.bottom, below[column]?.top));
    const sides = Array.from({length: cells.length + 1}, (_, column) => strongest(cells[column]?.left, cells[column - 1]?.right));
    for (const [borders, y] of [[upper, top], ...(last ? [[lower, bottom] as const] : [])] as const) {
      for (let column = 0; column < cells.length;) {
        const border = borders[column];
        if (!border) { column++; continue; }
        let end = column + 1;
        while (end < cells.length && same(border, borders[end])) end++;
        yield {x1: xs[column]! - extend(sides[column]), y1: y - (writer ? border.width / 2 : 0), x2: xs[end]! + extend(sides[end]), y2: y - (writer ? border.width / 2 : 0), border};
        column = end;
      }
    }
    for (let column = 0; column <= cells.length; column++) {
      const border = sides[column], previous = this.vertical[column];
      if (previous && (first || !same(previous.border, border) || previous.x1 !== xs[column])) {
        yield previous; this.vertical[column] = undefined;
      }
      if (border) {
        const end = bottom - extend(strongest(lower[column - 1], lower[column])) * (writer ? 2 : 1);
        if (this.vertical[column]) this.vertical[column]!.y2 = end;
        else this.vertical[column] = {x1: xs[column]!, y1: top + (writer ? 0 : extend(strongest(upper[column - 1], upper[column]))), x2: xs[column]!, y2: end, border};
      }
    }
    if (last) {
      for (const line of this.vertical) if (line) yield line;
      this.vertical = [];
    }
  }
}
