import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: LOGNORM.DIST LOGNORM.INV!F22/F23/F32 in IronCalc's workbook:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/STATISTICAL/LOGNORM.xlsx
it("saves LOGNORM.INV boundary errors and IFERROR results while preserving formulas and inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/lognorm-inv.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const sheet = book.sheets[0]!;
  const formulas = sheet.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(5);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets[sheet.name]!;
  const after = read(bytes).Sheets[sheet.name]!;
  for (const [address, cell] of Object.entries(before)) {
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
  }
  expect(after.B1).toMatchObject({ t: "e", v: 36 }); // #NUM!
  expect(after.B2).toMatchObject({ t: "e", v: 36 });
  expect(after.B3).toMatchObject({ t: "n", v: 1 });
  expect(after.B4).toMatchObject({ t: "n", v: 99 });
  expect(after.F5).toMatchObject({ t: "n", v: expect.closeTo(Math.exp(-2), 12), f: "LOGNORM.INV(A5,B5,C5)" });
  const saved = (await readXlsx(bytes, context)).sheets[0]!;
  for (const cell of sheet.cells.filter(cell => !cell.formula)) {
    expect(saved.cells.find(other => other.row === cell.row && other.column === cell.column)?.value).toEqual(cell.value);
  }
});
