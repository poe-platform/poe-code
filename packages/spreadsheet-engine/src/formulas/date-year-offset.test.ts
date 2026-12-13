import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["0,1,1", 1], ["999,1,1", 364880], ["1000,1,1", 365245],
  ["1800,1,1", 657439], ["1899,1,1", 693598], ["1899.9,1,1", 693598],
  ["1900,1,1", 1], ["2026,12,11", 46367],
  ["-1,1,1", "#NUM!"], ["-0.1,1,1", "#NUM!"], ["10000,1,1", "#NUM!"]
])("applies Excel's year offset and validation in DATE(%s)", (args, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=DATE(${args})`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/DATE.xlsx, Sheet1!D23: DATE(1800,1,1) = 657439.
it("recalculates uncached DATE formulas and dependents while preserving XLSX inputs and formulas", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/date-year-offset.xlsx", import.meta.url)), context);
  const sheet = book.sheets[0]!;
  const formulas = sheet.cells.filter(cell => cell.formula);
  const inputs = sheet.cells.filter(cell => !cell.formula);
  expect(formulas).toHaveLength(3);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook({ ...book, sheets: [{ ...sheet, cells: [...sheet.cells,
    { row: 1, column: 4, formula: "=YEAR(D2)", value: { kind: "blank" } },
    { row: 1, column: 5, formula: "=D2+1", value: { kind: "blank" } }
  ] }] }, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const input of inputs) {
    expect(saved.sheets[0]!.cells.find(cell => cell.row === input.row && cell.column === input.column)!.value)
      .toEqual(input.value);
  }
  for (const [address, row, column, formula, expected] of [
    ["D2", 1, 3, "=DATE(A2,B2,C2)", 657439],
    ["D3", 2, 3, "=DATE(A3,B3,C3)", 1],
    ["D4", 3, 3, "=DATE(A4,B4,C4)", 46367],
    ["E2", 1, 4, "=YEAR(D2)", 3700],
    ["F2", 1, 5, "=D2+1", 657440]
  ] as const) {
    const value = { kind: "number", value: expected };
    const savedCell = saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!;
    expect(savedCell).toMatchObject({ value, cachedResult: value, formulaDirty: false });
    expect(savedCell.formula!.toLowerCase()).toBe(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.formula!.toLowerCase());
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).not.toBe("e");
    expect(xml.children.find(node => node.localName === "f")!.text.toLowerCase()).toBe(formula.slice(1).toLowerCase());
    expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBe(expected);
  }
});
