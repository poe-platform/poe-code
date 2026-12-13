import type { OdpCellBorders } from "./odp-cell-borders.js";
import { docxTableParagraphProperty } from "./docx-table-paragraph-property.js";

/** Resolve each edge separately; an explicit nil still overrides lower regions. */
export function docxTableCellBorders(regions: readonly (OdpCellBorders | undefined)[], look: number, row: number, lastRow: boolean, header: boolean, column: number, lastColumn: boolean): OdpCellBorders {
  const borders: OdpCellBorders = {};
  for (const side of ["top", "right", "bottom", "left"] as const) {
    const candidates = regions.map(region => region?.[side] === undefined ? undefined : region);
    const selected = docxTableParagraphProperty(candidates, look, row, lastRow, header, column, lastColumn)?.[side];
    if (selected !== undefined) borders[side] = selected;
  }
  return borders;
}
