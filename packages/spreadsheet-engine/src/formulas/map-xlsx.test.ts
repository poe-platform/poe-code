import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };

it("recalculates uncached MAP formulas and preserves live XLSX formulas", async () => {
  const input = await readXlsx(await readFile(new URL("./fixtures/map-reduced.xlsx", import.meta.url)), context);
  const calculated = recalculateWorkbook(input, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  expect(saved.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual([160, 300, 2, 2, 300].map(value => ({ kind: "number", value })));
  for (const cell of input.sheets[0]!.cells) {
    const output = saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(cell.formula ? output.formula : output.value).toEqual(cell.formula ?? cell.value);
  }
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const formulas = xml.children.find(node => node.localName === "sheetData")!.children
    .flatMap(row => row.children).flatMap(cell => cell.children.filter(node => node.localName === "f"));
  expect(formulas).toHaveLength(5);
  expect(formulas.slice(0, 4).every(node => node.text.includes("_xlfn.MAP("))).toBe(true);
});

// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MAP_REDUCE.xlsx: independent Excel caches in G1:I2.
it("matches every Excel MAP cache, retains array bounds, and recalculates changed inputs after saving", async () => {
  const input = await readXlsx(await readFile(new URL("./fixtures/ironcalc-map-reduce.xlsx", import.meta.url)), context);
  const values = (book: Workbook) => [0, 1].map(row => [6, 7, 8].map(column =>
    book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value));
  const expected = [[68, 24, 9], [12, 115, 24]].map(row => row.map(value => ({ kind: "number", value })));
  expect(values(input)).toEqual(expected);
  const group = input.sheets[0]!.formulaGroups!.find(group => group.expression.includes("MAP("))!;
  expect(group.range).toEqual({ startRow: 0, endRow: 1, startColumn: 6, endColumn: 8 });
  const calculated = recalculateWorkbook(input, context, true);
  expect(values(calculated)).toEqual(expected);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  expect(values(saved)).toEqual(expected);
  expect(saved.sheets[0]!.formulaGroups!.find(other => other.expression.includes("MAP(")))
    .toMatchObject({ expression: group.expression, range: group.range });
  const changed: Workbook = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number", value: 10 } } : cell) })) };
  const next = recalculateWorkbook(changed, context, true);
  const reopened = await readXlsx(await createXlsxWriter("2008")(next, [], context), context);
  expect(values(reopened)).toEqual([[20, 24, 9], [12, 115, 24]].map(row => row.map(value => ({ kind: "number", value }))));
  expect(reopened.sheets[0]!.formulaGroups!.find(other => other.expression.includes("MAP(")))
    .toMatchObject({ expression: group.expression, range: group.range });
});
