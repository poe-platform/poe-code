import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const methods = [1, 2, 11, 12, 13, 14, 15, 16, 17];

// Zero, one and 123 expectations: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/WEEKDAY_WEEKNUM_ISOWEEKNUM_1900.xlsx, WEEKNUM rows 14–19 (Apache-2.0).
// Other boundaries count weeks from Excel's Sunday January 1, including February 29.
it.each([
  [0, [0, 1, 1, 1, 1, 1, 1, 1, 0]],
  [1, [1, 1, 1, 1, 1, 1, 1, 1, 1]],
  [2, [1, 2, 2, 1, 1, 1, 1, 1, 1]],
  [7, [1, 2, 2, 2, 2, 2, 2, 2, 1]],
  [8, [2, 2, 2, 2, 2, 2, 2, 2, 2]],
  [59, [9, 10, 10, 10, 9, 9, 9, 9, 9]],
  [60, [9, 10, 10, 10, 10, 9, 9, 9, 9]],
  [61, [9, 10, 10, 10, 10, 10, 9, 9, 9]],
  [62, [9, 10, 10, 10, 10, 10, 10, 9, 9]],
  [123, [18, 19, 19, 19, 19, 18, 18, 18, 18]],
  [366, [53, 54, 54, 53, 53, 53, 53, 53, 53]],
  [367, [1, 1, 1, 1, 1, 1, 1, 1, 1]]
] as const)("counts every first-day mode at serial %s", (serial, expected) => {
  for (const fraction of [0, 0.23, 0.999999]) {
    const cells: Cell[] = methods.map((method, column) => ({ row: 0, column,
      formula: `=WEEKNUM(${serial + fraction},${method})`, value: { kind: "blank" } }));
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Calendar", cells }] }, context, true);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(expected.map(value => ({ kind: "number", value })));
  }
});

it.each(["1900", "1904"] as const)("round-trips live formulas, serials and blank references in %s", async dateSystem => {
  const cells: Cell[] = [
    { row: 0, column: 0, value: { kind: "number", value: 123.23 } },
    ...methods.flatMap((method, column): Cell[] => [
      { row: 1, column, formula: `=WEEKNUM(A1,${method})`, value: { kind: "blank" } },
      { row: 2, column, formula: `=WEEKNUM(Z1,${method})`, value: { kind: "blank" } },
      { row: 3, column, formula: `=WEEKNUM(DATE(2026,1,1),${method})`, value: { kind: "blank" } }
    ])
  ];
  const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Calendar", cells }] };
  const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const output = await readXlsx(await createXlsxWriter("2008")(recalculateWorkbook(input, context, true), [], context), context);
  const expected = dateSystem === "1900"
    ? [[18, 19, 19, 19, 19, 18, 18, 18, 18], [0, 1, 1, 1, 1, 1, 1, 1, 0]]
    : [[19, 19, 19, 19, 18, 18, 18, 19, 19], [1, 1, 1, 1, 1, 1, 1, 1, 1]];
  expect(output.dateSystem).toBe(dateSystem);
  for (const cell of input.sheets[0]!.cells) {
    const value = cell.row === 0 ? cell.value : { kind: "number", value: cell.row === 3 ? 1 : expected[cell.row - 1]![cell.column] };
    expect(output.sheets[0]!.cells.find(saved => saved.row === cell.row && saved.column === cell.column))
      .toMatchObject({ row: cell.row, column: cell.column, value,
        ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
  }
});
