import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
};

// Excel caches: Sheet1!G13, G21, G26, G39 of the independent DB_DDB workbook.
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/FINANCIAL/DB_DDB.xlsx
it.each([
  ["DB(12,10,4,4.5,2)", 0.48879979875],
  ["DB(12,10,4,4,2)", 0.48879979875],
  ["DB(100,10.233,4.2312,3.2,12)", 14.1733713],
  ["DB(100,10.233,4.2312,3,12)", 14.1733713],
  ["DB(100,10,4,0,2)", "#NUM!"],
  ["DB(100,10,4,A1,2)", "#NUM!"],
  ["DB(100,10,4,-2,2)", "#NUM!"],
  ["DB(100,10,4,0.9,2)", "#NUM!"],
  ["DB(100,10,4,-0.9,2)", "#NUM!"],
  ["DB(100,0,2,0)", "#NUM!"],
  ["DB(12,10,4,1.9,2)", 0.09],
  ["DB(12,10,4,1,2)", 0.09],
  ["DB(12,10,4,5,2)", 0.389003173171875],
  ["DB(12,10,4,5.9,2)", 0.389003173171875],
  // The neighboring DDB function keeps fractional periods.
  ["DDB(100,0,4,1.5)", 50 * Math.sqrt(0.5)]
] as const)("calculates and saves the DB period regression %s", async (formula, value) => {
  const expected = typeof value === "number"
    ? { kind: "number", value: expect.closeTo(value, 12) }
    : { kind: "error", value };
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Report", cells: [
    { row: 0, column: 1, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(expected);
  const saved = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  expect(saved.sheets[0]!.cells[0]).toMatchObject({
    formula: `=${formula.replace("DDB", "ddb").replace("DB", "db")}`, value: expected, cachedResult: expected, formulaDirty: false
  });
});
