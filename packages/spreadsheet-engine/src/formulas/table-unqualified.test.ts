import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { rewriteReferences } from "./rewriting.js";
import { serializeExpression } from "./serialization.js";
import { resolveTableColumn } from "./table-columns.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["=SUM([Amount])", "=SUM(['#Amount])", "=SUM([Amount '[$'] '# '@ ''])", "=SUM([[Item]:[Amount]])", "=[[#This Row],[Amount]]"])(
  "preserves unqualified table syntax when serializing and copying %s", source => {
    const position = { sheet: "s", row: 4, column: 1 };
    for (const grammar of [excelGrammar, gnumericGrammar]) {
      const parsed = parseExpression(source, { position, grammar });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) throw new Error(parsed.diagnostic.message);
      expect(serializeExpression(parsed.document, grammar, false, true)).toBe(source);
      expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, row: 5 } })).toBe(source);
    }
  }
);

it("resolves only the containing table on the formula sheet, including its totals row", () => {
  const table = (name: string, ref: string, column: string) => ({
    source: "xlsx" as const, kind: "table", disposition: "retained" as const, data: {
      name: "table", namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
      attributes: { displayName: name, ref, totalsRowCount: "1" },
      children: [{ name: "tableColumns", children: [{ name: "tableColumn", attributes: { name: column } }] }]
    }
  });
  const book: Workbook = { sheets: [
    { id: "other", name: "Other", cells: [], unsupportedRecords: [table("WrongSheet", "B2:B6", "Amount")] },
    { id: "s", name: "Data", cells: [], unsupportedRecords: [table("WrongTable", "D2:D6", "Missing"), table("Owned", "B2:B6", "Amount")] }
  ] };
  const node = { kind: "table-column" as const, table: "", column: "amount", start: 0, end: 8 };
  const position = { sheet: "s", row: 5, column: 1 };
  expect(resolveTableColumn(book, node, position, () => {})).toMatchObject({
    first: { sheet: "Data", row: { value: 2 }, column: { value: 1 } },
    last: { sheet: "Data", row: { value: 4 }, column: { value: 1 } }
  });
  expect(resolveTableColumn(book, { ...node, column: "Missing" }, position, () => {})).toBeUndefined();
  for (const outside of [{ row: 0 }, { row: 6 }, { column: 0 }, { column: 2 }, { sheet: "absent" }]) {
    expect(resolveTableColumn(book, node, { ...position, ...outside }, () => {})).toBeUndefined();
  }
});

it.each(["2006", "2008"] as const)("imports and roundtrips a live unqualified XLSX totals formula (%s)", async edition => {
  const input = await readFile(new URL("./fixtures/table-unqualified-totals.xlsx", import.meta.url));
  const original = read(input);
  let book = await readXlsx(input, context);
  const tables = book.sheets.map(sheet => sheet.unsupportedRecords?.filter(record => record.kind === "table").map(record => record.data));
  expect(book.sheets[0]!.cells.find(cell => cell.row === 4 && cell.column === 1)).toMatchObject({
    formula: "=subtotal(109,[Amount])", value: { kind: "blank" }
  });
  for (const amount of [10, 100]) {
    if (amount === 100) {
      book = setCellText(book, { sheet: book.sheets[0]!.id, startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 }, "100", context);
      expect(book.sheets[0]!.cells.find(cell => cell.row === 4 && cell.column === 1)?.formulaDirty).toBe(true);
    }
    const before = structuredClone(book);
    const bytes = await createXlsxWriter(edition)(recalculateWorkbook(book, context), [], context);
    expect(book).toEqual(before);
    const saved = read(bytes);
    expect(saved.Sheets.Totals!.B5).toMatchObject({ f: "SUBTOTAL(109,[Amount])", t: "n", v: amount + 50 });
    expect(saved.Sheets.Totals!.G5).toMatchObject({ f: "SUM(Tbl[Amount])", t: "n", v: amount + 50 });
    expect(saved.Sheets.NoTotals!.G5).toMatchObject({ f: "SUM(Plain[Amount])", t: "n", v: 60 });
    for (const name of original.SheetNames) for (const [address, cell] of Object.entries(original.Sheets[name]!)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved.Sheets[name]![address]!.f).toBe(cell.f);
      else expect(saved.Sheets[name]![address]).toMatchObject({ t: cell.t, v: name === "Totals" && address === "B2" ? amount : cell.v });
    }
    book = await readXlsx(bytes, context);
    expect(book.sheets.map(sheet => sheet.unsupportedRecords?.filter(record => record.kind === "table").map(record => record.data))).toEqual(tables);
  }
});

it.each([{ row: 4, column: 1, formula: "=SUBTOTAL(109,[Missing])" },
  { row: 4, column: 6, formula: "=SUM([Amount])" }])("returns a reference error for an unresolved local column: %j", async ({ row, column, formula }) => {
  const input = await readFile(new URL("./fixtures/table-unqualified-totals.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const changed = setCellText(book, { sheet: book.sheets[0]!.id, startRow: row, endRow: row, startColumn: column, endColumn: column }, formula, context);
  const calculated = recalculateWorkbook(changed, context);
  expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
    formula, value: { kind: "error", value: "#REF!" }
  });
});
