import {DEFAULT_SHEET_SIZE, type Range, type Sheet} from "@poe-code/spreadsheet-ast";
import {odfObject} from "./odf-write-support.js";
import {metadataNode} from "./xlsx-write-support.js";

/** Finite border runs contribute ink; whole-axis default tails do not. */
export function odfBorderExtent(sheet: Sheet, tick: (amount?: number) => void): Range | undefined {
  let extent: Range | undefined;
  const size = sheet.size ?? DEFAULT_SHEET_SIZE;
  for (const record of sheet.unsupportedRecords ?? []) {
    tick();
    if (record.source !== "Gnumeric_OpenCalc:openoffice" || record.kind !== "table-cell" || record.disposition !== "retained") continue;
    const data = odfObject(record.data);
    const {row, column, rows, columns} = data ?? {};
    if (typeof row !== "number" || typeof column !== "number" || typeof rows !== "number" || typeof columns !== "number") continue;
    const endRow = row + rows - 1, endColumn = column + columns - 1;
    if (![row, column, rows, columns, endRow, endColumn].every(Number.isSafeInteger) || row < 0 || column < 0 || rows <= 0 || columns <= 0) continue;
    // Importers retain repeated default runs compactly, including tails that
    // stop just short of the sheet boundary. Never expand those into cells.
    if (rows >= DEFAULT_SHEET_SIZE.rows || columns >= DEFAULT_SHEET_SIZE.columns || endRow >= size.rows - 1 || endColumn >= size.columns - 1) continue;
    const style = metadataNode(odfObject(data?.style)?.gnumeric, tick);
    if (!style?.children.some(node => node.name === "StyleBorder" && node.children.some(edge => {
      tick(); return Number(edge.attributes.Style ?? 0) > 0;
    }))) continue;
    extent = {startRow: Math.min(extent?.startRow ?? row, row), startColumn: Math.min(extent?.startColumn ?? column, column),
      endRow: Math.max(extent?.endRow ?? endRow, endRow), endColumn: Math.max(extent?.endColumn ?? endColumn, endColumn)};
  }
  return extent;
}
