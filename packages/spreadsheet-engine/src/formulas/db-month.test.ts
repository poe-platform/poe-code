import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
};

// Independent Excel caches: Sheet1!G10:G18, G20, G24, G40 and G42 in
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/FINANCIAL/DB_DDB.xlsx
it.each([
  ["DB(100,10,4,3,1.8)", 23.7171306],
  ["DB(100,10,4,3,1)", 23.7171306],
  ["DB(100,10,4,3,13)", "#NUM!"],
  ["DB(100,10,4,3,-1)", "#NUM!"],
  ["DB(100,10,4,3,-2)", "#NUM!"],
  ["DB(100,10,4,3,0)", "#NUM!"],
  ["DB(100,10,4,3,C1)", "#NUM!"],
  ["DB(100,10,4,3,0.9)", "#NUM!"],
  ["DB(100,10,4,3,-0.9)", "#NUM!"],
  ["DB(45,10,4,2,12.7)", 9.676395],
  ["DB(45,10,4,2,12)", 9.676395],
  ["DB(45,10,4,2)", 9.676395],
  ["DB(100,10,4,3,9.2222)", 16.5293754],
  ["DB(100,10,4,3,10.77723)", 15.630906],
  ["DB(100,8.78,4,3,1.4)", 23.8637568],
  ["DB(100,10.233,4.2312,3,12)", 14.1733713],
  ["DB(100,10.233,4.2312,3,12.7)", 14.1733713],
  ["DB(100,10,4,1,2)", 7.3],
  ["DB(100,10,4,1,2.8)", 7.3],
  ["DB(23,10,4,5,2)", 1.8687313963962309],
  ["DB(23,10,4,5,2.8)", 1.8687313963962309],
  ["DB(100,10,4,1,13)", "#NUM!"],
  ["DB(23,10,4,5,0)", "#NUM!"],
] as const)("calculates and saves the DB month result for %s", async (formula, result) => {
  const expected = typeof result === "number"
    ? { kind: "number", value: expect.closeTo(result, 10) }
    : { kind: "error", value: result };
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Report", cells: [
    { row: 0, column: 1, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(expected);
  const saved = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  expect(saved.sheets[0]!.cells[0]).toMatchObject({
    formula: expect.any(String), value: expected, cachedResult: expected, formulaDirty: false
  });
});
