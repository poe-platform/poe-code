import { parseA1, type Workbook } from "@poe-code/spreadsheet-ast";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { metadataNode } from "../codecs/xlsx-write-support.js";
import { decodeXlsxString } from "../codecs/xlsx-strings.js";
import type { FormulaNode, ParsePosition } from "./ast.js";

/** Bind the live column against the retained table, excluding headers and totals. */
export function resolveTableColumn(book: Workbook, node: Extract<FormulaNode, { kind: "table-column" }>, position: ParsePosition, tick: () => void): Extract<FormulaNode, { kind: "reference" }> | undefined {
  for (const sheet of book.sheets) for (const record of sheet.unsupportedRecords ?? []) {
    tick();
    if (record.kind !== "table") continue;
    const table = metadataNode(record.data, tick);
    if (table?.namespace !== "http://schemas.openxmlformats.org/spreadsheetml/2006/main" ||
      foldSheetName(table.attributes.displayName ?? table.attributes.name ?? "") !== foldSheetName(node.table)) continue;
    const columns = table.children.find(child => { tick(); return child.name === "tableColumns"; });
    const index = columns?.children.findIndex(column => {
      tick(); return column.name === "tableColumn" && foldSheetName(decodeXlsxString(column.attributes.name ?? "")) === foldSheetName(node.column);
    }) ?? -1;
    if (index < 0) return undefined;
    const addresses = (table.attributes.ref ?? "").split(":");
    if (addresses.length > 2) return undefined;
    let first, last;
    try { first = parseA1(addresses[0]!); last = parseA1(addresses[1] ?? addresses[0]!); } catch { return undefined; }
    const headers = Number(table.attributes.headerRowCount ?? 1), totals = Number(table.attributes.totalsRowCount ?? 0);
    if (![headers, totals].every(count => Number.isSafeInteger(count) && count >= 0) ||
      first.row + headers > last.row - totals || first.column + index > last.column || last.row >= 1048576 || last.column >= 16384) return undefined;
    if (node.currentRow && (position.row < first.row + headers || position.row > last.row - totals)) return undefined;
    const column = { value: first.column + index, relative: false };
    return { kind: "reference", start: node.start, end: node.end,
      first: { sheet: sheet.name, row: { value: node.currentRow ? position.row : first.row + headers, relative: false }, column },
      last: { sheet: sheet.name, row: { value: node.currentRow ? position.row : last.row - totals, relative: false }, column } };
  }
  return undefined;
}
