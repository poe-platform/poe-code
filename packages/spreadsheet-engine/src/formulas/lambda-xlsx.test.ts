import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };

it.each(["lambda-plain.xlsx", "lambda-excel.xlsx"])("preserves live LAMBDA formulas through %s", async filename => {
  const input = await readXlsx(await readFile(new URL(`./fixtures/${filename}`, import.meta.url)), context);
  const calculated = recalculateWorkbook(input, context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual([3, 3].map(value => ({ kind: "number", value })));
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  for (const cell of input.sheets[0]!.cells) {
    const output = saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(cell.formula ? output.formula : output.value).toEqual(cell.formula ?? cell.value);
  }
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = xml.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const results = cells.filter(cell => cell.children.some(node => node.localName === "f"));
  expect(results.map(cell => cell.children.find(node => node.localName === "v")!.text)).toEqual(["3", "3"]);
  expect(results[0]!.children.find(node => node.localName === "f")!.text.toUpperCase()).toContain("_XLFN.LAMBDA(");
  const changed = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: 7 } } : cell) })) };
  const next = recalculateWorkbook(changed, context, true);
  const reopened = await readXlsx(await createXlsxWriter("2008")(next, [], context), context);
  expect(reopened.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual([8, 8].map(value => ({ kind: "number", value })));
});

// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/MINUS_MINUS.xlsx (Apache-2.0).
it("recalculates the public workbook containing an immediately invoked array LAMBDA", async () => {
  const input = await readXlsx(await readFile(new URL("./fixtures/lambda-minus-minus.xlsx", import.meta.url)), context);
  const calculated = recalculateWorkbook(input, context, true);
  const output = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  expect(output.sheets[0]!.cells.find(cell => cell.row === 26 && cell.column === 5)!.value).toEqual({ kind: "number", value: 1 });
  const formulas = input.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas.length).toBeGreaterThan(42);
  for (const cell of input.sheets[0]!.cells) {
    const saved = output.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    if (cell.formula) {
      expect(saved.formula).toBeTruthy();
      expect(saved.value).toEqual(calculated.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!.value);
      if (cell.formula.includes("LAMBDA")) expect(saved.formula).toEqual(cell.formula);
    } else expect(saved.value).toEqual(cell.value);
  }
  const changed = { ...output, sheets: output.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "string" as const, value: "different" } } : cell) })) };
  expect(recalculateWorkbook(changed, context, true).sheets[0]!.cells.find(cell => cell.row === 26 && cell.column === 5)!.value)
    .toEqual({ kind: "number", value: 0 });
});
