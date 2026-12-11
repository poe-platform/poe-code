import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["1900", "1900,2,28", 59],
  ["1900", "1900,2,29", 60],
  ["1900", "1900,2,30", 61],
  ["1900", "1900,3,1", 61],
  ["1900", "1900,3,0", 60],
  ["1900", "1900,3,-1", 59],
  ["1900", "1900,3,-60", 0],
  ["1900", "1900,1,60", 60],
  ["1900", "1900,1,61", 61],
  ["1900", "1900,14,0", 397],
  ["1900", "1901,-10,29", 60],
  ["1900", "1900,1,0", 0],
  ["1900", "0,2,29", 60],
  ["1900", "1900,2.9,29.9", 60],
  ["1900", '"1900","2","29"', 60],
  ["1900", "2000,2,28", 36584],
  ["1900", "2000,2,29", 36585],
  ["1900", "2000,2,30", 36586],
  ["1900", "2000,3,0", 36585],
  ["1900", "2100,2,28", 73109],
  ["1900", "2100,2,29", 73110],
  ["1900", "2100,3,0", 73109],
  ["1904", "1900,2,28", -1402],
  ["1904", "1900,2,29", -1401],
  ["1904", "1900,2,30", -1400],
  ["1904", "1900,3,0", -1402],
  ["1904", "1904,1,1", 0],
  ["1904", "2000,2,29", 35123],
  ["1904", "2100,2,29", 71648]
] as const)("normalizes DATE(%s calendar, %s) to %s", (dateSystem, args, value) => {
  const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula: `=DATE(${args})`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "number", value });
});

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/DATE_around_1900.xlsx, Sheet1!A18: DATE(1900,2,30) = 61.
it("saves corrected DATE caches and dependent values without changing XLSX inputs or formulas", async () => {
  const serials = [59, 60, 61, 61, 60, 36585, 73110];
  const input = await readXlsx(await readFile(new URL("./fixtures/date-normalization.xlsx", import.meta.url)), context);
  for (const cell of input.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(input, context, true), [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const xmlCells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [row, serial] of serials.entries()) {
    for (const [column, expected] of [["D", serial], ["E", serial + 1]] as const) {
      const cell = xmlCells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `${column}${row + 1}`))!;
      expect(cell.children.find(node => node.localName === "f")!.text)
        .toBe(column === "D" ? `DATE(A${row + 1},B${row + 1},C${row + 1})` : `D${row + 1}+1`);
      expect(cell.children.find(node => node.localName === "v")!.text).toBe(String(expected));
    }
  }
  const saved = await readXlsx(bytes, context);
  for (const cell of input.sheets[0]!.cells) {
    const value = cell.column < 3 ? cell.value : { kind: "number", value: serials[cell.row]! + cell.column - 3 };
    expect(saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ row: cell.row, column: cell.column, value,
        ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
  }
});
