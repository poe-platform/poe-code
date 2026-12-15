import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { Workbook, CellValue } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readXlsx } from "@poe-code/xlsx-ast";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

function withoutCaches(book: Workbook): Workbook {
  return { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    if (!cell.formula) return cell;
    const { cachedResult: ignored, ...rest } = cell;
    return { ...rest, value: { kind: "blank" as const } };
  }) })) };
}

function results(book: Workbook) {
  return book.sheets[0]!.cells.filter(cell => cell.formula && cell.column > 0).map(cell => cell.value);
}

it.each(["strict", "extended"] as const)("exports numeric XLSX matrix products in %s ODS", async profile => {
  const book = await readXlsx(await readFile(new URL("./fixtures/mmult/numeric.xlsx", import.meta.url)), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula)).toEqual([
    '=SUM(EXCEL.MMULT(A1:B2,D1:E2))', '=SUM(EXCEL.MMULT(TRANSPOSE(A1:B2),D1:E2))',
    '=mdeterm(A1:B2)', '=SUM(A1:B2)'
  ]);
  const before = structuredClone(book), expected = [46, -4, 10, 6].map(value => ({ kind: "number", value }));
  const bytes = await createOdfWriter(profile)(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  expect(xml).not.toContain("EXCEL.MMULT");
  expect(xml).toContain("SUM(MMULT(");
  expect(xml).toContain("TRANSPOSE([.A1:.B2])");
  expect(book).toEqual(before);
  for (const source of [book, await readOdf(bytes, context)]) {
    const calculated = recalculateWorkbook(withoutCaches(source), context, true);
    expect(results(calculated)).toEqual(expected);
    expect(results(recalculateWorkbook(withoutCaches(calculated), context, true))).toEqual(expected);
    expect(calculated.sheets[0]!.cells.filter(cell => !cell.formula).map(cell => cell.value))
      .toEqual(book.sheets[0]!.cells.filter(cell => !cell.formula).map(cell => cell.value));
  }
});

it("preserves Excel nonnumeric rejection and typed errors in exported single-cell matrices", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/mmult/boundaries.xlsx", import.meta.url)), context);
  const before = structuredClone(book), expected = [6, "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#N/A"]
    .map(value => ({ kind: typeof value === "number" ? "number" : "error", value }));
  expect(results(recalculateWorkbook(withoutCaches(book), context, true))).toEqual(expected);
  const bytes = await createOdfWriter("strict")(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  expect(xml).not.toContain("EXCEL.MMULT");
  expect(xml).toContain("[.A6:.A6]");
  const reopened = withoutCaches(await readOdf(bytes, context));
  expect(results(recalculateWorkbook(reopened, context, true))).toEqual(expected);
  expect(book).toEqual(before);
  // Guards remain live: a numeric export must reject a later text edit.
  const changed: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => cell.row === 0 && cell.column === 0
      ? { ...cell, value: { kind: "string" as const, value: "3" } } : cell) })) };
  expect(results(recalculateWorkbook(changed, context, true))[0]).toEqual({ kind: "error", value: "#VALUE!" });
});

it.each<CellValue>([
  { kind: "number", value: 0 }, { kind: "number", value: 3 },
  { kind: "string", value: "7" }, { kind: "string", value: "Pending" },
  { kind: "boolean", value: true }, { kind: "blank" }, { kind: "error", value: "#DIV/0!" }
])("guards nested products and both matrix operands for %j", async value => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value },
    ...['SUM(EXCEL.MMULT(EXCEL.MMULT({2},TRANSPOSE(A1:A1)),{3}))',
      'SUM(EXCEL.MMULT(A1:A1,{2}))'].map((formula, row) =>
      ({ row, column: 2, formula: "=" + formula, value: { kind: "blank" as const } }))
  ] }] };
  const bytes = await createOdfWriter("strict")(book, [], context);
  const expected = [6, 2].map(factor => value.kind === "number" ? { kind: "number", value: value.value * factor }
    : value.kind === "error" ? value : { kind: "error", value: "#VALUE!" });
  expect(results(recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true)))
    .toEqual(expected);
});

it("keeps native matrix coercion and unrelated function names distinct", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "Pending" } },
    { row: 0, column: 1, formula: '=MMULT(A1:A1,{2})', value: { kind: "blank" } },
    { row: 1, column: 1, formula: '=EXCEL.MMULT_CUSTOM("EXCEL.MMULT")', value: { kind: "blank" } }
  ] }] };
  const bytes = await createOdfWriter("strict")(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  expect(xml).toContain('table:formula="of:=MMULT([.A1:.A1];{2})"');
  expect(xml).toContain('ORG.GNUMERIC.EXCEL.MMULT_CUSTOM(&quot;EXCEL.MMULT&quot;)');
  expect(results(recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true))[0])
    .toEqual({ kind: "number", value: 0 });
});

it.each([
  ['EXCEL.MMULT({"Pending",#N/A},{1;1})', "#VALUE!"],
  ['EXCEL.MMULT({#N/A,"Pending"},{1;1})', "#N/A"],
  ['EXCEL.MMULT({1,2},{1,2})', "#VALUE!"],
  ['EXCEL.MMULT({1,2},{1;#DIV/0!})', "#DIV/0!"]
])("preserves matrix error order and dimensions in %s", async (formula, value) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 1, formula: "=" + formula, arrayStringLiterals: true, value: { kind: "blank" } }
  ] }] };
  expect(results(recalculateWorkbook(book, context, true))).toEqual([{ kind: "error", value }]);
  const bytes = await createOdfWriter("strict")(book, [], context);
  expect(results(recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true)))
    .toEqual([{ kind: "error", value }]);
});
