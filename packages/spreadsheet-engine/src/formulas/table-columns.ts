import { parseA1, type Workbook } from "@poe-code/spreadsheet-ast";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { metadataNode } from "../codecs/xlsx-write-support.js";
import { decodeXlsxString } from "../codecs/xlsx-strings.js";
import type { FormulaNode, ParsePosition } from "./ast.js";

/** Bind live column endpoints against the retained table, including the selected table sections. */
export function resolveTableColumn(book: Workbook, node: Extract<FormulaNode, { kind: "table-column" }>, position: ParsePosition, tick: () => void): Extract<FormulaNode, { kind: "reference" }> | undefined {
  for (const sheet of book.sheets) for (const record of sheet.unsupportedRecords ?? []) {
    tick();
    if (record.kind !== "table" || !node.table && sheet.id !== position.sheet) continue;
    const table = metadataNode(record.data, tick);
    if (table?.namespace !== "http://schemas.openxmlformats.org/spreadsheetml/2006/main" ||
      node.table && foldSheetName(table.attributes.displayName ?? table.attributes.name ?? "") !== foldSheetName(node.table)) continue;
    const addresses = (table.attributes.ref ?? "").split(":");
    if (addresses.length > 2) return undefined;
    let first, last;
    try { first = parseA1(addresses[0]!); last = parseA1(addresses[1] ?? addresses[0]!); } catch { return undefined; }
    if (!node.table && (position.row < first.row || position.row > last.row ||
      position.column < first.column || position.column > last.column)) continue;
    const columns = table.children.find(child => { tick(); return child.name === "tableColumns"; });
    const firstName = foldSheetName(node.column ?? ""), lastName = foldSheetName(node.lastColumn ?? node.column ?? "");
    let index = -1, lastIndex = -1;
    for (const [i, column] of (columns?.children ?? []).entries()) {
      tick();
      if (column.name !== "tableColumn") continue;
      const name = foldSheetName(decodeXlsxString(column.attributes.name ?? ""));
      if (name === firstName) index = i;
      if (name === lastName) lastIndex = i;
      if (index >= 0 && lastIndex >= 0) break;
    }
    if (node.column !== undefined && (index < 0 || lastIndex < 0)) return undefined;
    const headers = Number(table.attributes.headerRowCount ?? 1), totals = Number(table.attributes.totalsRowCount ?? 0);
    if (![headers, totals].every(count => Number.isSafeInteger(count) && count >= 0) ||
      first.row + headers > last.row - totals || first.column + Math.max(index, lastIndex) > last.column || last.row >= 1048576 || last.column >= 16384) return undefined;
    if (node.column === undefined) { index = 0; lastIndex = last.column - first.column; }
    const sections = node.sections ?? ["#DATA"];
    const all = sections.includes("#ALL");
    const rows: [number, number][] = [];
    if ((all || sections.includes("#HEADERS")) && headers) rows.push([first.row, first.row + headers - 1]);
    if (all || sections.includes("#DATA")) rows.push([first.row + headers, last.row - totals]);
    if ((all || sections.includes("#TOTALS")) && totals) rows.push([last.row - totals + 1, last.row]);
    if (!rows.length) return undefined;
    const firstRow = Math.min(...rows.map(row => row[0])), lastRow = Math.max(...rows.map(row => row[1]));
    if (node.currentRow && (position.row < first.row + headers || position.row > last.row - totals)) return undefined;
    return { kind: "reference", start: node.start, end: node.end,
      first: { sheet: sheet.name, row: { value: node.currentRow ? position.row : firstRow, relative: false }, column: { value: first.column + Math.min(index, lastIndex), relative: false } },
      last: { sheet: sheet.name, row: { value: node.currentRow ? position.row : lastRow, relative: false }, column: { value: first.column + Math.max(index, lastIndex), relative: false } } };
  }
  return undefined;
}
