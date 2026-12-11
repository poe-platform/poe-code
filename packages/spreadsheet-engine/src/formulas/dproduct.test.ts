import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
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

it.each<{ name: string; values: CellValue[]; expected: number }>([
  { name: "blank fields", values: [{ kind: "blank" }], expected: 0 },
  { name: "text fields", values: [{ kind: "string", value: "10" }], expected: 0 },
  { name: "blank and text fields", values: [{ kind: "blank" }, { kind: "string", value: "text" }], expected: 0 },
  { name: "numeric zero", values: [{ kind: "number", value: 0 }, { kind: "number", value: 10 }], expected: 0 },
  { name: "ordinary products", values: [{ kind: "number", value: 10 }, { kind: "number", value: 20 }], expected: 200 },
  { name: "mixed fields", values: [{ kind: "blank" }, { kind: "string", value: "10" },
    { kind: "number", value: -2 }, { kind: "number", value: 3 }], expected: -6 }
])("DPRODUCT handles matching $name", ({ values, expected }) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Records", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "Region" } },
    { row: 0, column: 1, value: { kind: "string", value: "Amount" } },
    ...values.flatMap((value, index) => [
      { row: index + 1, column: 0, value: { kind: "string" as const, value: "East" } },
      { row: index + 1, column: 1, value }
    ]),
    { row: 0, column: 3, value: { kind: "string", value: "Region" } },
    { row: 1, column: 3, value: { kind: "string", value: "East" } },
    ...["2", '"Amount"'].map((field, row) => ({ row, column: 5,
      formula: `=DPRODUCT(A1:B${values.length + 1},${field},D1:D2)`, value: { kind: "blank" as const } }))
  ] }] };
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual([0, 1].map(() => ({ kind: "number", value: expected })));
});

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATABASE/DCOUNT_DCOUNTA_DGET_DPRODUCT.xlsx,
// DPRODUCT!B26 caches 0 when Region/North-East selects no records.
it("saves zero for no matching records and preserves XLSX formulas and control results", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/dproduct-empty.xlsx", import.meta.url)), context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(4);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [row, expected] of [[1, 0], [2, 0], [3, 0], [5, 10]] as const) {
    const formula = formulas.find(cell => cell.row === row && cell.column === 5)!.formula!;
    const value = { kind: "number", value: expected };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 5))
      .toMatchObject({ formula, value, cachedResult: value, formulaDirty: false });
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `F${row + 1}`))!;
    expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).not.toBe("e");
    expect(xml.children.find(node => node.localName === "f")!.text).toBe(formula.startsWith("=") ? formula.slice(1) : formula);
    expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBe(expected);
  }
});
