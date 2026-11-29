import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ['INDEX(D!A2:D8,3,1)', "cherry"],
  ['SUM(INDEX(D!A2:D8,0,3))', 50],
  ['SUM(INDEX(D!C2:D8,2,0))', 20.25],
  ['MAX(INDEX(D!C2:D8,,2))', 10],
  ['COUNTA(INDEX(D!A2:D8,0,2))', 7],
  ['SUM(INDEX(D!A1:D8,0,MATCH("qty",D!A1:D1,0)))', 50],
  ['SUM(INDEX(D!C2:D8,2,))', 20.25],
  ['SUM(INDEX(D!C2:D8,0,0))', 69],
  ['INDEX(D!A1:D1,3)', "qty"],
  ['SUM(INDEX({1,2;3,4},0,2))', 6],
  ['SUM(INDEX({1,2;3,4},2,0))', 7],
  ['SUM(INDEX({1,2;3,4},0,0))', 10],
  ['SUM(INDEX(D!A2:D8,-1,2))', "#REF!"],
  ['SUM(INDEX(D!A2:D8,0,5))', "#REF!"],
  ['SUM(INDEX(D!A2:D8,8,0))', "#REF!"],
  ['SUM(INDEX(D!A2:D8,1,-1))', "#REF!"]
] as const)("evaluates %s", (formula, expected) => {
  const rows = [
    ["name", "region", "qty", "price"], ["apple", "North", 10, 1.5],
    ["banana", "South", 20, 0.25], ["cherry", "North", 5, 10],
    ["apple", "East", 7, 1.75], ["date", "South", 0, 3],
    ["elder", "West", -4, 2.5], ["fig", "North", 12, 0]
  ];
  const result = recalculateWorkbook({ sheets: [
    { id: "f", name: "F", cells: [{ row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }] },
    { id: "d", name: "D", cells: rows.flatMap((values, row) => values.map((value, column) => ({
      row, column, value: (typeof value === "number" ? { kind: "number", value } : { kind: "string", value }) as CellValue
    }))) }
  ] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000 }
  }, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : expected === "#REF!" ? "error" : "string", value: expected
  });
});
