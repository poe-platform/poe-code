import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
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

it.each([-1, 0, 0.9, 3, 3.9, 10, 18, 20, 22, 149, 151])("returns NUM for unsupported WEEKNUM method %s", method => {
  expect(calculate(`=WEEKNUM(46023,${method})`)).toEqual({ kind: "error", value: "#NUM!" });
  expect(calculate(`=ERROR.TYPE(WEEKNUM(46023,${method}))`)).toEqual({ kind: "number", value: 6 });
});

// January 1, 2025 is Wednesday; these are the first starts of week 2.
it.each([[1, 5], [2, 6], [11, 6], [12, 7], [13, 8], [14, 2], [15, 3], [16, 4], [17, 5]])(
  "preserves WEEKNUM method %s and its fractional coercion", (method, day) => {
    for (const dateSystem of ["1900", "1904"] as const) {
      for (const value of [method, method + 0.9]) {
        expect(calculate(`=WEEKNUM(DATE(2025,1,${day - 1}),${value})`, dateSystem)).toEqual({ kind: "number", value: 1 });
        expect(calculate(`=WEEKNUM(DATE(2025,1,${day}),${value})`, dateSystem)).toEqual({ kind: "number", value: 2 });
      }
    }
  }
);

it.each([21, 21.9, 150, 150.9])("preserves ISO WEEKNUM method %s", method => {
  expect(calculate(`=WEEKNUM(DATE(2021,1,1),${method})`)).toEqual({ kind: "number", value: 53 });
});

it.each([
  ['=WEEKNUM(46023,"invalid")', "#VALUE!"],
  ['=WEEKNUM("invalid",3)', "#VALUE!"],
  ["=WEEKNUM(60,11)", "#VALUE!"],
  ["=WEEKNUM(60,3)", "#VALUE!"],
  ["=WEEKNUM(#DIV/0!,3)", "#DIV/0!"],
  ["=WEEKNUM(46023,#N/A)", "#N/A"],
  ["=WEEKNUM(46023,1/0)", "#DIV/0!"]
])("preserves argument errors for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it.each(["=WEEKNUM(46023)", '=WEEKNUM(46023,"1")', '=WEEKNUM("46023",1)'])("preserves numeric coercion for %s", formula => {
  expect(calculate(formula)).toEqual({ kind: "number", value: 1 });
});

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/WEEKDAY_WEEKNUM_ISOWEEKNUM.xlsx, WEEKNUM!D2/L2/N2.
it("saves NUM caches and valid week numbers without rewriting formulas", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Calendar", cells: [
    { row: 1, column: 0, value: { kind: "number", value: 46023 } },
    ...[3, 0, 18, 1, 21].map((method, index): Cell => ({
      row: index + 1, column: 1, formula: `=WEEKNUM(A2,${method})`, value: { kind: "blank" }
    }))
  ] }] };
  const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const calculated = recalculateWorkbook(input, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const cell of input.sheets[0]!.cells) {
    const value = cell.column === 0 ? cell.value : cell.row <= 3
      ? { kind: "error", value: "#NUM!" } : { kind: "number", value: 1 };
    expect(saved.sheets[0]!.cells.find(savedCell => savedCell.row === cell.row && savedCell.column === cell.column))
      .toMatchObject({ row: cell.row, column: cell.column, value,
        ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
  }
});
