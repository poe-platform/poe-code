import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates the uncached 1900 leap day workbook while preserving formulas and input types", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/datevalue-leap-day.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const sheet = book.sheets[0]!;
  const formulas = sheet.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(4);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const controls: CellValue[] = [
    { kind: "boolean", value: true }, { kind: "boolean", value: false },
    { kind: "number", value: 60 }, { kind: "string", value: "2/30/1900" },
    { kind: "string", value: "2/29/2100" }
  ];
  const extended = { ...book, sheets: [{ ...sheet, cells: [
    ...sheet.cells,
    ...controls.flatMap((value, index) => [
      { row: index + 5, column: 0, value },
      { row: index + 5, column: 1, formula: `=DATEVALUE(A${index + 6})`, value: { kind: "blank" as const } }
    ]),
    { row: 1, column: 2, formula: "=B2+1", value: { kind: "blank" as const } },
    { row: 2, column: 2, formula: "=B3-B2", value: { kind: "blank" as const } }
  ] }] };
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(extended, context, true), [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const xmlCells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  // Independent Excel caches: IronCalc DATE_AND_TIME/DATE.xlsx Sheet1!D9 is 60.
  const expected: Record<string, number> = { B2: 60, B3: 60, B4: 61, B5: 36585, C2: 61, C3: 0 };
  const saved = read(bytes).Sheets[sheet.name]!;
  for (const [address, value] of Object.entries(expected)) {
    const xml = xmlCells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(String(value));
    expect(saved[address]).toMatchObject({ t: "n", v: value });
  }
  for (const cell of extended.sheets[0]!.cells.filter(cell => cell.formula)) {
    const address = `${cell.column === 1 ? "B" : "C"}${cell.row + 1}`;
    expect(saved[address]!.f).toBe(cell.formula!.slice(1).toUpperCase());
    const xml = xmlCells.find(item => item.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.children.find(node => node.localName === "f")!.text).toBe(cell.formula!.slice(1).toUpperCase());
  }
  for (let row = 6; row <= 10; row++) expect(saved[`B${row}`]).toMatchObject({ t: "e", v: 15 });
  const reloaded = await readXlsx(bytes, { ...context, signal: new AbortController().signal });
  for (const cell of extended.sheets[0]!.cells.filter(cell => !cell.formula)) {
    expect(reloaded.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)?.value).toEqual(cell.value);
  }
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 2)?.value)
    .toEqual({ kind: "number", value: 61 });
});
