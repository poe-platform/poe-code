import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
};

// Excel caches in Sheet1!G20, G30:G35 and G42 supply the numeric controls.
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/FINANCIAL/DB_DDB.xlsx
it.each([
  ["DB(0,10,4,1,2)", 0],
  ["DB(0,1,4,1,2)", 0],
  ["DB(FALSE,10,4,1,2)", 0],
  ["DB(0,TRUE,4,1,2)", 0],
  ["DB(0,0,4,1)", 0],
  ["DB(0,10,4,4,2)", 0],
  ["DB(0,10,4,5,2)", 0],
  ["DB(100,10,4,1,2)", 7.3],
  ["DB(1,10,4,1,2)", -0.12966666666666665],
  ["DB(23,10,4,5,2)", 1.8687313963962309],
  ["DDB(0,10,4,1,2)", 0]
] as const)("calculates and saves the depreciation cache for %s", async (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Report", cells: [
    { row: 0, column: 1, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  const value = { kind: "number", value: expected === 0 ? 0 : expect.closeTo(expected, 12) };
  expect(book.sheets[0]!.cells[0]!.value).toEqual(value);
  const saved = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  expect(saved.sheets[0]!.cells[0]!.formula?.toUpperCase()).toBe(`=${formula.toUpperCase()}`);
  expect(saved.sheets[0]!.cells[0]).toMatchObject({
    value, cachedResult: value, formulaDirty: false
  });
});

it.each([
  ["DB(0,-1,4,1,2)", "#NUM!"],
  ["DB(0,10,0,1,2)", "#NUM!"],
  ["DB(0,10,-1,1,2)", "#NUM!"],
  ["DB(0,10,4,0,2)", "#NUM!"],
  ["DB(0,10,4,-1,2)", "#NUM!"],
  ["DB(0,10,4,6,2)", "#NUM!"],
  ["DB(0,10,4,1,0)", "#NUM!"],
  ["DB(0,10,4,1,-1)", "#NUM!"],
  ["DB(0,10,4,1,13)", "#NUM!"],
  ['DB(0,"invalid",4,1,2)', "#VALUE!"],
  ["DB(0,10,4,1,1/0)", "#DIV/0!"]
] as const)("preserves argument errors for zero-cost %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Report", cells: [
    { row: 0, column: 1, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: expected });
});
