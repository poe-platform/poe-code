import { expect, it } from "vitest";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { rewriteReferences } from "./rewriting.js";
import { excelGrammar, gnumericGrammar, odfGrammar, sylkGrammar } from "./conventions.js";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { resolveTableColumn } from "./table-columns.js";

const position = { sheet: "report", row: 0, column: 1 };

it.each(["PaidInvoices", "Table1", "A1"])("retains the table identity of %s when copying a column formula", table => {
  const source = `=SUM(${table}[Revenue])+A1`;
  const parsed = parseExpression(source, { position, grammar: excelGrammar });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(serializeExpression(parsed.document, gnumericGrammar, false, true)).toBe(source);
  expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, row: 1 } })).toBe(`=SUM(${table}[Revenue])+A2`);
  expect(() => serializeExpression(parsed.document, odfGrammar)).toThrow("table column reference");
});

it("roundtrips escaped table column delimiters without treating them as selectors", () => {
  const source = "=SUM(Invoices[Amount '[$'] '# '@ ''])";
  const parsed = parseExpression(source, { position, grammar: excelGrammar });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.document.root).toMatchObject({ kind: "call", args: [{ kind: "table-column", table: "Invoices", column: "Amount [$] # @ '" }] });
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(source);
});

it.each(["=SUM(Invoices[Revenue)", "=SUM(Invoices[])", "=SUM(Invoices[@Revenue])"])("rejects malformed or unsupported table selectors: %s", source => {
  expect(parseExpression(source, { position, grammar: excelGrammar }).ok).toBe(false);
});

it("retains relative R1C1 references in the SYLK grammar", () => {
  const parsed = parseExpression("=R[1]C[-1]", { position, grammar: sylkGrammar });
  expect(parsed.ok && parsed.document.root).toMatchObject({ kind: "reference", first: { row: { relative: true, value: 1 }, column: { relative: true, value: -1 } } });
});

it("preserves current-row selectors and their escapes when copying formulas", () => {
  const source = "=ReadingTable[[#This Row],[Reading '#]]-B2";
  const parsed = parseExpression(source, { position: { ...position, row: 2 }, grammar: excelGrammar });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(source);
  expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, row: 3 } }))
    .toBe("=ReadingTable[[#This Row],[Reading '#]]-B3");
});

it.each(["=T[[#This Row],[Reading]", "=T[[#This Row],[]]"])("rejects invalid current-row selectors: %s", source => {
  expect(parseExpression(source, { position, grammar: excelGrammar }).ok).toBe(false);
});

it.each(["=SUM(Table1[[A]:[B]])+A1", "=SUM(Table1[[Amount '[$'] '#]:[End '@ '']])+A1"])("preserves live column spans and escaped endpoints: %s", source => {
  for (const grammar of [excelGrammar, gnumericGrammar]) {
    const parsed = parseExpression(source, { position, grammar });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) continue;
    expect(serializeExpression(parsed.document, grammar, false, true)).toBe(source);
    expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, row: 1 } })).toBe(source.slice(0, -2) + "A2");
  }
});

it.each(["=T[[A]:[B]", "=T[[A]:[]]", "=T[[]:[B]]", "=T[[A]:B]]", "=T[[A],[B]]", "=T[[A]:[#All]]"])("rejects invalid column spans: %s", source => {
  expect(parseExpression(source, { position, grammar: excelGrammar }).ok).toBe(false);
});

it("binds escaped span endpoints by name, including intervening columns but excluding headers and totals", () => {
  const columns = ["Amount [$] #", "Between", "End @ '", "Outside"];
  const book: Workbook = { sheets: [{ id: "data", name: "Data", cells: [], unsupportedRecords: [{
    source: "xlsx", kind: "table", disposition: "retained", data: {
      name: "table", namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
      attributes: { displayName: "Table1", ref: "B2:E5", totalsRowCount: "1" },
      children: [{ name: "tableColumns", children: columns.map(name => ({ name: "tableColumn", attributes: { name } })) }]
    }
  }] }] };
  for (const source of ["=table1[[amount '[$'] '#]:[End '@ '']]", "=Table1[[End '@ '']:[Amount '[$'] '#]]"]) {
    const parsed = parseExpression(source, { position, grammar: excelGrammar });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.document.root.kind !== "table-column") throw new Error("Expected table span");
    expect(resolveTableColumn(book, parsed.document.root, position, () => {})).toMatchObject({
      first: { sheet: "Data", row: { value: 2, relative: false }, column: { value: 1, relative: false } },
      last: { sheet: "Data", row: { value: 3, relative: false }, column: { value: 3, relative: false } }
    });
    expect(resolveTableColumn(book, { ...parsed.document.root, column: "Missing" }, position, () => {})).toBeUndefined();
    expect(resolveTableColumn(book, { ...parsed.document.root, lastColumn: "Missing" }, position, () => {})).toBeUndefined();
  }
});

it.each([
  "T[#Headers]", "T[#Data]", "T[#Totals]", "T[#All]",
  "T[[#Headers],[#Data]]", "T[[#Data],[#Totals]]",
  "T[[#Headers],[#Data],[#Totals],[A]:[B]]",
  "T[[#Headers],[#Data],[Amount '#]]", "T[[#Data],[#Totals],[A]:[B]]",
  "T[[#This Row],[A]:[B]]"
])("preserves section selectors when serializing and copying %s", reference => {
  const source = `=SUM(${reference})+A1`;
  const parsed = parseExpression(source, { position, grammar: excelGrammar });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(source);
  expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, row: 1 } })).toBe(`=SUM(${reference})+A2`);
  expect(() => serializeExpression(parsed.document, odfGrammar)).toThrow("table column reference");
});

it.each([
  "T[[#Data],[]]", "T[[#Data],[#Data]]", "T[[#Unknown],[A]]", "T[[#Data],[#Totals]",
  "T[[#This Row],[#Data],[A]]", "T[[#All],[#Data]]", "T[[#Headers],[#Totals]]"
])("rejects malformed section selectors %s", source => {
  expect(parseExpression(`=${source}`, { position, grammar: excelGrammar }).ok).toBe(false);
});
