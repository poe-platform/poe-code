import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const expected = [0, .3413447460685429, -.3413447460685429, .4772498680518208, -.4772498680518208, 3.989422804014327e-13, .3413447460685429];

it.each([
  ["GAUSS(0)", 0], ["GAUSS(1)", expected[1]], ["GAUSS(-1)", expected[2]],
  ["GAUSS(2)", expected[3]], ["GAUSS(-2)", expected[4]],
  ["GAUSS(1e-12)", expected[5]], ["GAUSS(-1e-12)", -expected[5]!],
  ["GAUSS(40)", .5], ["GAUSS(-40)", -.5],
  ['GAUSS("bad")', "#VALUE!"], ["GAUSS(#N/A)", "#N/A"]
] as const)("evaluates %s", (formula, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
  if (typeof value === "number") {
    expect(result.kind).toBe("number");
    if (result.kind === "number") expect(Math.abs(result.value - value)).toBeLessThanOrEqual(Math.abs(value) * 2e-15);
  } else expect(result).toEqual({ kind: "error", value });
});

// Cache-free reduction of IronCalc's Apache-2.0 GAUSS.xlsx:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/STATISTICAL/GAUSS.xlsx
it.each(["2006", "2008"] as const)("roundtrips live GAUSS formulas and constants through XLSX %s", async version => {
  const input = await readFile(new URL("./fixtures/gauss.xlsx", import.meta.url));
  const book = await readXlsx(input, context), before = structuredClone(book);
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml"));
  expect(xml).toContain("_xlfn.GAUSS(0)");
  const saved = await readXlsx(bytes, context);
  expect(book).toEqual(before);
  expect(saved.sheets[0]!.cells).toHaveLength(before.sheets[0]!.cells.length);
  for (const cell of before.sheets[0]!.cells) {
    const actual = saved.sheets[0]!.cells.find(c => c.row === cell.row && c.column === cell.column)!;
    expect(actual.formula).toBe(cell.formula);
    if (!cell.formula) { expect(actual.value).toEqual(cell.value); continue; }
    expect(actual.value.kind).toBe("number");
    if (actual.value.kind === "number") expect(Math.abs(actual.value.value - expected[cell.row]!)).toBeLessThanOrEqual(Math.abs(expected[cell.row]!) * 2e-15);
    expect(actual.cachedResult).toEqual(actual.value);
    expect(actual.formulaDirty).toBe(false);
  }
});
