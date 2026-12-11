import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ['NUMBERVALUE("")', 0],
  ['NUMBERVALUE(" ")', 0],
  ['NUMBERVALUE("   ")', 0],
  ['NUMBERVALUE(CHAR(9)&" "&CHAR(9))', 0],
  ['NUMBERVALUE("",",",".")', 0],
  ['NUMBERVALUE(" ","."," ")', 0],
  ['NUMBERVALUE("123.50")', 123.5],
  ['NUMBERVALUE("0")', 0],
  ['NUMBERVALUE(0)', 0],
  ['NUMBERVALUE(123.5)', 123.5],
  ['NUMBERVALUE("abc")', "#VALUE!"],
  ['NUMBERVALUE("+")', "#VALUE!"],
  ['NUMBERVALUE(".")', "#VALUE!"],
  ['NUMBERVALUE(",")', "#VALUE!"],
  ['NUMBERVALUE("1.5.5")', "#VALUE!"],
  ['NUMBERVALUE("",".",".")', "#VALUE!"],
  ['NUMBERVALUE(" ","",",")', "#VALUE!"],
  ['NUMBERVALUE("",".","")', "#VALUE!"],
  ['NUMBERVALUE("","..",",")', "#VALUE!"],
  ['NUMBERVALUE(1/0)', "#DIV/0!"]
] as const)("evaluates %s without treating malformed text as empty", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});

it("returns numeric zero for absent, blank, empty-text and whitespace cell references", () => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", cells: [
    { row: 1, column: 0, value: { kind: "blank" } },
    { row: 2, column: 0, value: { kind: "string", value: "" } },
    { row: 3, column: 0, value: { kind: "string", value: " \t " } },
    { row: 4, column: 0, formula: '=IF(TRUE,"","unused")', value: { kind: "blank" } },
    ...[0, 1, 2, 3, 4].map(row => ({
      row, column: 1, formula: `=NUMBERVALUE(A${row + 1})`, value: { kind: "blank" as const }
    })),
    { row: 0, column: 2, formula: '=ISNUMBER(B1)', value: { kind: "blank" } },
    { row: 1, column: 2, formula: '=COUNT(B1:B5)', value: { kind: "blank" } },
    { row: 2, column: 2, formula: '=NUMBERVALUE(A1,".",".")', value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
    .toEqual(Array.from({ length: 5 }, () => ({ kind: "number", value: 0 })));
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value)).toEqual([
    { kind: "boolean", value: true },
    { kind: "number", value: 5 },
    { kind: "error", value: "#VALUE!" }
  ]);
});
