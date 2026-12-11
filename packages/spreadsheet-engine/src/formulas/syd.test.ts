import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
};

// Excel error references: Sheet1!F2/F3/F7/F10/F11/F20/F22 in
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/FINANCIAL/SLN_SYD.xlsx
it.each([
  [100, 5, 5, 6, "#NUM!"],
  [100, 5, 5, 5.4, "#NUM!"],
  [290, 2, 5, null, "#NUM!"],
  [290, 2, 5, -0.2, "#NUM!"],
  [100, 5, 5, 1, 31.666666666666668],
  [100, 5, 5, 5, 6.333333333333333],
  [100, 5, 5, 0, "#NUM!"],
  [100, 0, 2, 4, "#NUM!"],
  [100, 5, 5, 0.5, 34.833333333333336],
  [100, 5, 5, 4.5, 9.5],
  [100, 5, 2.5, 2.5, 21.714285714285715],
  [100, 5, 2.5, 2.6, "#NUM!"],
  [100, 5, 0, 1, "#NUM!"],
  [100, 5, -1, 1, "#NUM!"],
] as const)("calculates and saves SYD(%s,%s,%s,%s)", async (cost, salvage, life, period, result) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Finance", cells: [
    ...[cost, salvage, life, period].flatMap((value, column) => value === null ? [] : [
      { row: 1, column, value: { kind: "number" as const, value } }
    ]),
    { row: 1, column: 4, formula: "=SYD(A2,B2,C2,D2)", value: { kind: "blank" } }
  ] }] };
  const expected = typeof result === "number"
    ? { kind: "number", value: expect.closeTo(result, 12) }
    : { kind: "error", value: result };
  const calculated = recalculateWorkbook(book, context, true);
  expect(calculated.sheets[0]!.cells.find(cell => cell.column === 4)!.value).toEqual(expected);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  const formulaCell = saved.sheets[0]!.cells.find(cell => cell.column === 4)!;
  expect(formulaCell.formula?.toUpperCase()).toBe("=SYD(A2,B2,C2,D2)");
  expect(formulaCell).toMatchObject({
    value: expected, cachedResult: expected, formulaDirty: false
  });
  expect(saved.sheets[0]!.cells.filter(cell => cell.column < 4)).toMatchObject(book.sheets[0]!.cells.filter(cell => cell.column < 4));
});
