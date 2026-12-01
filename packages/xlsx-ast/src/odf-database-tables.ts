import { formatA1, parseA1, type Cell, type Sheet, type Workbook, type UnsupportedRecord } from "@poe-code/spreadsheet-ast";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { odfObject } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { metadataNode, type ElementWriter } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { encodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { odfGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import type { ControlPart } from "./xlsx-controls.js";

/** Database definitions are workbook metadata; only their header cells need indexing. */
export function odfDatabaseTables(book: Workbook, context: CapabilityContext, charge: (amount?: number) => void) {
  const handled = new Set<UnsupportedRecord>();
  const names = new Set<string>(), ids = new Set<number>();
  const tables = new Map<string, { id: number; name: string; ref: string; row: number; column: number;
    endRow: number; endColumn: number; header: boolean; buttons: boolean; labels: Map<number, string> }[]>();
  function unsupported(): never { throw new SsconvertError("unsupported-feature", "Unsupported ODF database table definition for XLSX"); }
  for (const sheet of book.sheets) for (const record of sheet.unsupportedRecords ?? []) if (record.kind === "table") {
    const node = metadataNode(record.data, charge);
    if (node) { ids.add(Number(node.attributes.id)); names.add((node.attributes.displayName ?? node.attributes.name ?? "").toLowerCase()); }
  }
  let nextId = 1;
  for (const record of book.unsupportedRecords ?? []) {
    if (record.source !== "Gnumeric_OpenCalc:openoffice" || record.kind !== "database-ranges") continue;
    const container = metadataNode(odfObject(record.data)?.xml, charge);
    if (!container || !["urn:oasis:names:tc:opendocument:xmlns:table:1.0", "http://openoffice.org/2000/table"].includes(container.namespace)) unsupported();
    for (const node of container.children) {
      charge();
      const a = node.attributes, name = a.name ?? "", address = a["target-range-address"] ?? "";
      // Saved sorts describe an earlier operation; exporting must not reorder cells.
      // metadataNode already charges the entire descriptor against the work budget.
      if (node.namespace !== container.namespace || node.name !== "database-range" ||
        node.children.some(child => child.namespace !== container.namespace || child.name !== "sort") ||
        a.orientation !== undefined && a.orientation !== "row" || !name || name.length > 255 || names.has(name.toLowerCase())) unsupported();
      if (Object.keys(a).some(key => !["name", "target-range-address", "orientation", "contains-header", "display-filter-buttons",
        "on-update-keep-styles", "on-update-keep-size"].includes(key))) unsupported();
      // Excel table names cannot be references, contain spaces, or start with digits.
      for (const [index, c] of [...name].entries()) if (!(c === "_" || c.toLowerCase() !== c.toUpperCase() || index > 0 && (c === "." || c >= "0" && c <= "9"))) unsupported();
      if (["r", "c"].includes(name.toLowerCase())) unsupported();
      let cellName = false;
      try { const cell = parseA1(name); cellName = cell.row < 1048576 && cell.column < 16384; } catch { /* Not a cell address. */ }
      if (cellName) unsupported();
      const parsed = parseExpression("=[" + address + "]", { grammar: odfGrammar,
        position: { sheet: book.sheets[0]?.name ?? "", row: 0, column: 0 }, onWork: charge, signal: context.signal,
        maximumDepth: context.limits.formulaDepth, maximumNodes: context.limits.workbookNodes ?? Infinity,
        maximumLength: context.limits.workbookTextBytes ?? context.limits.outputBytes });
      if (!parsed.ok || parsed.document.root.kind !== "reference") unsupported();
      const first = parsed.document.root.first, last = parsed.document.root.last ?? first;
      const sheet = book.sheets.find(s => s.name === first.sheet);
      if (!sheet || first.workbook || last.workbook || (last.sheet ?? first.sheet) !== sheet.name || !first.row || !first.column || !last.row || !last.column) unsupported();
      const row = first.row.value, column = first.column.value, endRow = last.row.value, endColumn = last.column.value;
      if (row < 0 || column < 0 || endRow < row || endColumn < column || endRow >= 1048576 || endColumn >= 16384) unsupported();
      for (const key of ["contains-header", "display-filter-buttons"]) if (a[key] !== undefined && !["true", "false", "1", "0"].includes(a[key]!)) unsupported();
      const header = !["false", "0"].includes(a["contains-header"] ?? "true"), buttons = ["true", "1"].includes(a["display-filter-buttons"] ?? "false");
      if (buttons && !header) unsupported();
      const existing = tables.get(sheet.id) ?? [];
      if (existing.some(t => row <= t.endRow && endRow >= t.row && column <= t.endColumn && endColumn >= t.column)) unsupported();
      while (ids.has(nextId)) { charge(); nextId++; }
      const id = nextId++; ids.add(id); names.add(name.toLowerCase());
      existing.push({ id, name, ref: formatA1(row, column) + ":" + formatA1(endRow, endColumn), row, column, endRow, endColumn, header, buttons, labels: new Map() });
      tables.set(sheet.id, existing);
    }
    handled.add(record);
  }
  return {
    handled,
    cell(sheet: Sheet, cell: Cell) {
      for (const table of tables.get(sheet.id) ?? []) {
        charge();
        if (!table.header || cell.row !== table.row || cell.column < table.column || cell.column > table.endColumn) continue;
        const value = cell.cachedResult ?? cell.value;
        if (value.kind === "byte-string") unsupported();
        const label = cell.displayedText ?? (value.kind === "blank" ? "" : String(value.value));
        charge(label.length);
        if (label) table.labels.set(cell.column, label);
      }
    },
    parts(sheet: Sheet, xml: ElementWriter, namespace: string): ControlPart[] {
      return (tables.get(sheet.id) ?? []).map(table => {
        const labels = new Set<string>(); let columns = "";
        for (let column = table.column; column <= table.endColumn; column++) {
          charge();
          const base = table.labels.get(column) ?? `Column${column - table.column + 1}`;
          let label = base, suffix = 2;
          while (labels.has(label.toLowerCase())) { charge(); label = base + suffix++; }
          if (label.length > 255) unsupported();
          labels.add(label.toLowerCase());
          columns += xml("tableColumn", { id: column - table.column + 1, name: encodeXlsxString(label) });
        }
        return { name: `tables/odfTable${table.id}.xml`, relation: "table", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml",
          content: xml("table", { xmlns: namespace, id: table.id, name: encodeXlsxString(table.name), displayName: encodeXlsxString(table.name), ref: table.ref,
            headerRowCount: table.header ? 1 : 0, totalsRowCount: 0 },
          (table.buttons ? xml("autoFilter", { ref: table.ref }) : "") + xml("tableColumns", { count: table.endColumn - table.column + 1 }, columns)) };
      });
    }
  };
}
