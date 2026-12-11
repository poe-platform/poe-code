import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Cube-root expectations also occur in IronCalc's Excel-saved POWER.xlsx, D3/F9:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/POWER.xlsx
it("round trips Excel negative roots with live formulas, typed inputs and dependent calculations", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/excel-negative-roots.xlsx", import.meta.url));
  const imported = await readXlsx(input, context);
  for (const cell of imported.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(cell.value).toEqual({ kind: "blank" });
  }
  const book = { ...imported, sheets: imported.sheets.map(sheet => ({ ...sheet, cells: [...sheet.cells,
    { row: 0, column: 2, formula: "=B1+B2+B3", value: { kind: "blank" as const }, formulaDirty: true },
    { row: 1, column: 2, formula: "=FORMULATEXT(B1)", value: { kind: "blank" as const }, formulaDirty: true },
    { row: 2, column: 2, formula: "=FORMULATEXT(B2)", value: { kind: "blank" as const }, formulaDirty: true }
  ] })) };
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets[imported.sheets[0]!.name]!;
  const after = read(bytes).Sheets[imported.sheets[0]!.name]!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const [address, value] of [["B1", -2], ["B2", -2], ["B3", -2], ["B4", 64], ["B6", 2], ["C1", -6]] as const) {
    expect(after[address]).toMatchObject({ t: "n", v: value });
  }
  expect(after.B5).toMatchObject({ t: "e", v: 36 });
  expect(after.C2).toMatchObject({ t: "s", v: "=POWER(-8,1/3)" });
  expect(after.C3).toMatchObject({ t: "s", v: "=(-8)^(1/3)" });
  expect(after.A3).toMatchObject({ t: "s", v: " 2024-01-10 " });
  expect(after.C1!.f).toBe("B1+B2+B3");
  const reopened = await readXlsx(bytes, context);
  const savedAgain = await createXlsxWriter("2008")(recalculateWorkbook(reopened, context, true), [], context);
  expect(read(savedAgain).Sheets).toEqual(read(bytes).Sheets);
});
