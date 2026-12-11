import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(formula: string, dateSystem: "1900" | "1904" = "1900") {
  return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Calendar", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/WEEKDAY_WEEKNUM_ISOWEEKNUM_1900.xlsx, WEEKNUM columns M and X.
it.each([[0, 52], [1, 52], [123, 18], [123.23, 18], [46023, 1], [46029, 2], [2958465, 52]])(
  "matches Excel ISO week for serial %s", (serial, value) => {
    for (const formula of [`=ISOWEEKNUM(${serial})`, `=WEEKNUM(${serial},21)`, `=WEEKNUM(${serial},150)`])
      expect(calculate(formula), formula).toEqual({ kind: "number", value });
  }
);

// Excel's serial weekdays put Monday at 2, 9, ... and count the fictitious leap day.
it.each([[2, 1], [7, 1], [8, 1], [9, 2], [58, 9], [59, 9], [60, 9], [61, 9], [64, 9], [65, 10]])(
  "counts early-1900 ISO boundaries for serial %s", (serial, value) => {
    expect(calculate(`=ISOWEEKNUM(${serial})`)).toEqual({ kind: "number", value });
    expect(calculate(`=WEEKNUM(${serial},21)`)).toEqual({ kind: "number", value });
  }
);

it.each(["1900", "1904"] as const)("preserves modern boundaries and typed XLSX caches in %s", async dateSystem => {
  const cases = [
    ["ISOWEEKNUM(B1)", dateSystem === "1900" ? 52 : 53],
    ["WEEKNUM(B1,21)", dateSystem === "1900" ? 52 : 53],
    ["ISOWEEKNUM(B2)", dateSystem === "1900" ? 52 : 53],
    ["ISOWEEKNUM(FALSE)", dateSystem === "1900" ? 52 : 53],
    ["WEEKNUM(B2,21)", "#VALUE!"],
    ["ISOWEEKNUM(B3)", 18],
    ["ISOWEEKNUM(#DIV/0!)", "#DIV/0!"],
    ["WEEKNUM(1,#N/A)", "#N/A"],
    ["ISOWEEKNUM(-1)", "#NUM!"],
    ["WEEKNUM(-1,21)", "#NUM!"],
    ['ISOWEEKNUM("invalid")', "#VALUE!"],
    ["ISOWEEKNUM(DATE(2021,1,1))", 53],
    ["WEEKNUM(DATE(2021,1,4),21)", 1],
    ["ISOWEEKNUM(DATE(2018,12,31))", 1],
    ["WEEKNUM(DATE(2020,12,31),21)", 53],
    ["ISOWEEKNUM(59)", 9],
    ["ISOWEEKNUM(60)", 9],
    ["ISOWEEKNUM(61)", 9]
  ] as const;
  const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Calendar", cells: [
    ...cases.map(([formula], row) => ({ row, column: 0, formula: `=${formula}`, value: { kind: "blank" as const } })),
    { row: 0, column: 1, value: { kind: "number", value: 1 } },
    { row: 1, column: 1, value: { kind: "boolean", value: true } },
    { row: 2, column: 1, value: { kind: "string", value: "123" } }
  ] }] };
  const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const saved = await readXlsx(await createXlsxWriter("2008")(recalculateWorkbook(input, context, true), [], context), context);
  expect(saved.dateSystem).toBe(dateSystem);
  for (const cell of input.sheets[0]!.cells.filter(cell => cell.column === 1))
    expect(saved.sheets[0]!.cells.find(savedCell => savedCell.row === cell.row && savedCell.column === 1))
      .toMatchObject({ row: cell.row, column: cell.column, value: cell.value });
  for (const [row, [, result]] of cases.entries()) {
    const value = { kind: typeof result === "number" ? "number" : "error", value: result };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)).toMatchObject({
      formula: input.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)!.formula, value, cachedResult: value, formulaDirty: false
    });
  }
});
