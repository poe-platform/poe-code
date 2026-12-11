import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Reduced uncached workbook. COUNT("Hola") = 0 matches Sheet1!D27/H27 in:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/STATISTICAL/COUNT.xlsx
it("saves numeric Excel COUNT caches and dependents without changing inputs or live formulas", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/excel-count.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(7);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const withDependents = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [
    ...sheet.cells,
    ...formulas.map(cell => ({ row: cell.row, column: 2,
      formula: `=IFERROR(B${cell.row + 1}+10,-1)`, value: { kind: "number" as const, value: 999 } }))
  ] })) };
  const sheetName = book.sheets[0]!.name;
  const original = read(input, { sheetStubs: true }).Sheets[sheetName]!;
  const expected = [0, 2, 1, 2, 1, 0, 1];
  let current: typeof book = withDependents;
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(current, context, true), [], context);
    const saved = read(output).Sheets[sheetName]!;
    for (const [address, cell] of Object.entries(original)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved[address]!.f).toBe(cell.f);
      else expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    for (const [index, value] of expected.entries()) {
      expect(saved[`B${index + 1}`]).toMatchObject({ t: "n", v: value });
      expect(saved[`C${index + 1}`]).toMatchObject({ t: "n", v: value + 10, f: `IFERROR(B${index + 1}+10,-1)` });
    }
    current = await readXlsx(output, context);
  }
});
