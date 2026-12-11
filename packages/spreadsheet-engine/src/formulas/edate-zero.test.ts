import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/EDATE_issue_1399.xlsx: C3 = EDATE(A3,B3), both inputs truly blank,
// has Excel's numeric cache 0; C2 = EDATE(A2,B2), blank and 5, has cache 152.
const cases = [
  ["EDATE(0,0)", 0, 0],
  ["EDATE(A3,B3)", 0, 0],
  ["EDATE(A3,A3)", 0, 0],
  ["EDATE(0,0.9)", 0, 0],
  ["EDATE(0,-0.9)", 0, 0],
  ["EDATE(0.5,0)", 0, 0],
  ["EDATE(0,5)", 152, 152],
  ["EDATE(A3,5)", 152, 152],
  ["EDATE(45292,1)", 45323, 45323],
  ["EDATE(31,-1)", 0, 0],
  ["EDATE(1,-1)", "#NUM!", -30],
  ["EDATE(-1,0)", "#NUM!", "#NUM!"],
  ["EDATE(2958466,0)", "#NUM!", "#NUM!"],
  ["EDATE(TRUE,0)", "#VALUE!", "#VALUE!"],
  ["EDATE(0,FALSE)", "#VALUE!", "#VALUE!"],
  ["EDATE(0,1/0)", "#DIV/0!", "#DIV/0!"],
  ["EOMONTH(0,0)", "#NUM!", 30],
  ["EOMONTH(45292,1)", 45351, 45350]
] as const;

it.each(["1900", "1904"] as const)("preserves EDATE serial zero and bounds in the %s date system", dateSystem => {
  const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Dates", cells: cases.map(([formula], row) => ({
    row, column: 2, formula: `=${formula}`, value: { kind: "blank" }
  })) }] };
  const output = recalculateWorkbook(book, context, true);
  cases.forEach(([formula, windows, mac], row) => {
    const value = dateSystem === "1900" ? windows : mac;
    expect(output.sheets[0]!.cells[row]!.value, formula)
      .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  });
});

it.each(["1900", "1904"] as const)("round-trips live EDATE formulas, inputs and typed caches with %s dates", async dateSystem => {
  const sheet = utils.aoa_to_sheet([[0], ["0"], [], [false]]);
  cases.forEach(([f], row) => { sheet[`C${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new();
  source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
  utils.book_append_sheet(source, sheet, "Dates");
  const input = write(source, { type: "buffer", bookType: "xlsx" });
  const imported = await readXlsx(input, context);
  expect(imported.dateSystem).toBe(dateSystem);
  expect(imported.sheets[0]!.cells.filter(cell => cell.column < 2 && cell.row === 2)).toEqual([]);
  for (const cell of imported.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(cell.value).toEqual({ kind: "blank" });
  }
  const output = await createXlsxWriter("2008")(recalculateWorkbook(imported, context, true), [], context);
  const before = read(input).Sheets.Dates!;
  const saved = read(output);
  expect(Boolean(saved.Workbook?.WBProps?.date1904)).toBe(dateSystem === "1904");
  const after = saved.Sheets.Dates!;
  for (const address of ["A1", "A2", "A4"]) {
    expect(after[address]).toMatchObject({ t: before[address]!.t, v: before[address]!.v });
  }
  expect(after.A3).toBeUndefined();
  expect(after.B3).toBeUndefined();
  cases.forEach(([, windows, mac], row) => {
    const value = dateSystem === "1900" ? windows : mac;
    const cache = typeof value === "number" ? { t: "n", v: value }
      : { t: "e", v: { "#NUM!": 36, "#VALUE!": 15, "#DIV/0!": 7 }[value] };
    expect(after[`C${row + 1}`]).toMatchObject({ f: before[`C${row + 1}`]!.f, ...cache });
  });
});
