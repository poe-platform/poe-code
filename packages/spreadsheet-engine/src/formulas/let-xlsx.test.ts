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

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/LOGICAL/LET.xlsx (Apache-2.0), plus the reduced reproduction.
it.each([
  ["let-reduced.xlsx", [4, 38, 34, 4]],
  ["let-excel.xlsx", [4, 38, 9, "#NAME?", 34, 8]]
] as const)("recalculates %s preserving live formulas and typed inputs", async (filename, expected) => {
  const input = await readXlsx(await readFile(new URL(`./fixtures/${filename}`, import.meta.url)), context);
  const formulas = input.sheets[0]!.cells.filter(cell => cell.formula);
  const calculated = recalculateWorkbook(input, context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value.kind === "blank" ? undefined : cell.value.value)).toEqual(expected);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  for (const cell of input.sheets[0]!.cells) {
    const output = saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(cell.formula ? output.formula : output.value).toEqual(cell.formula ?? cell.value);
  }
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = xml.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const results = cells.filter(cell => cell.children.some(node => node.localName === "f"));
  expect(results).toHaveLength(formulas.length);
  expect(results.map(cell => cell.children.find(node => node.localName === "v")!.text)).toEqual(expected.map(String));
  for (const cell of results) {
    const formula = cell.children.find(node => node.localName === "f")!.text;
    if (formula.toUpperCase().includes("LET(")) expect(formula.toUpperCase()).toContain("_XLFN.LET(");
  }
  if (filename === "let-excel.xlsx") {
    const changed = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 9 && cell.column === 3 ? { ...cell, value: { kind: "number" as const, value: 10 } } : cell) })) };
    const next = recalculateWorkbook(changed, context, true);
    expect(next.sheets[0]!.cells.find(cell => cell.row === 9 && cell.column === 5)!.value).toEqual({ kind: "number", value: 17 });
  }
});
