import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine/engine";
import { readXlsx, createXlsxWriter } from "./index.js";

it("recalculates Excel LET workbooks with the declared engine dependency", async () => {
  const context = { own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = await readXlsx(await readFile(new URL("../../spreadsheet-engine/src/formulas/fixtures/let-excel.xlsx", import.meta.url)), context);
  const changed = { ...input, sheets: input.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 9 && cell.column === 3 ? { ...cell, value: { kind: "number" as const, value: 10 } } : cell) })) };
  const result = recalculateWorkbook(changed, context, true);
  const output = await readXlsx(await createXlsxWriter("2008")(result, [], context), context);
  const formulas = output.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas.map(cell => cell.value)).toEqual([4, 38, 9, "#NAME?", 34, 17].map(value =>
    ({ kind: typeof value === "number" ? "number" : "error", value })));
  expect(formulas.map(cell => cell.formula)).toEqual(input.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula));
  expect(output.sheets[0]!.cells.filter(cell => !cell.formula).map(cell => cell.value))
    .toEqual(changed.sheets[0]!.cells.filter(cell => !cell.formula).map(cell => cell.value));
});
