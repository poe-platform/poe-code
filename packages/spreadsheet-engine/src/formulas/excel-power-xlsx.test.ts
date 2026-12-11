import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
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

it.each(["2006", "2008"] as const)("saves Excel negative-power overflow as typed XLSX errors (%s)", async version => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["POWER(0.5,-2000)", "e", 7], ["(0.5)^(-2000)", "e", 7],
    ["POWER(0.1,-400)", "e", 7], ["0.1^(-400)", "e", 7],
    ["POWER(-1e-200,-3)", "e", 7], ["(-1e-200)^(-3)", "e", 7],
    ["ERROR.TYPE(A4)", "n", 2], ["IFERROR(A1,42)", "n", 42],
    ["IFERROR(ERROR.TYPE(0.1^(-400)),99)", "n", 2],
    ["POWER(10,400)", "e", 36], ["10^400", "e", 36],
    ["POWER(2,-2)", "n", 0.25], ["POWER(-4,0.5)", "e", 36],
    ["POWER(0,-1)", "e", 7], ["0^(-1)", "e", 7],
    ["POWER(-8,1/3)", "n", -2], ["(-8)^(1/3)", "n", -2]
  ] as const;
  const sheet = utils.aoa_to_sheet([]);
  cases.forEach(([f], row) => { sheet[`A${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:A${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(cases.map(() => ({ kind: "blank" })));
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes).Sheets.Checks!;
    book = await readXlsx(bytes, context);
    cases.forEach(([f, t, v], row) => {
      expect(saved[`A${row + 1}`]).toMatchObject({ f, t, v });
      const value = t === "e" ? { kind: "error", value: v === 7 ? "#DIV/0!" : "#NUM!" } : { kind: "number", value: v };
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0))
        .toMatchObject({ value, cachedResult: value, formulaDirty: false });
    });
  }
});
