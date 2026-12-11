import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ['NUMBERVALUE("1.234,5",",;",".;")', 1234.5],
  ['NUMBERVALUE("1,234.5",".decimal",",group")', 1234.5],
  ['NUMBERVALUE("1.234,5",",",".")', 1234.5],
  ['NUMBERVALUE("1,234.5",".",",")', 1234.5],
  ['NUMBERVALUE("1,234.5",".decimal")', 1234.5],
  ['NUMBERVALUE("1.234,5",",;",".")', 1234.5],
  ['NUMBERVALUE("1.234,5",",",".;")', 1234.5],
  ['NUMBERVALUE("1😀234٫5","٫decimal","😀group")', 1234.5],
  ['NUMBERVALUE("1😀5","😀decimal",",group")', 1.5],
  ['NUMBERVALUE("1.234,5%%",",;",".;")', 0.12345],
  ['NUMBERVALUE(" ",",;",".;")', 0],
  ['NUMBERVALUE("1.5",".decimal",".group")', "#VALUE!"],
  ['NUMBERVALUE("1😀5","😀decimal","😀group")', "#VALUE!"],
  ['NUMBERVALUE("1.5","",",group")', "#VALUE!"],
  ['NUMBERVALUE("1.5",".decimal","")', "#VALUE!"],
  ['NUMBERVALUE("abc",",;",".;")', "#VALUE!"],
  ['NUMBERVALUE("1,5,5",",;",".;")', "#VALUE!"],
  ['NUMBERVALUE("1,5.0",",;",".;")', "#VALUE!"],
  ['NUMBERVALUE("1.234,5;",",;",".;")', "#VALUE!"],
  ['NUMBERVALUE("28-Nov-2026",".decimal",",group")', "#VALUE!"],
  ['NUMBERVALUE(1/0,".decimal",",group")', "#DIV/0!"],
  ['NUMBERVALUE("1.5",1/0,",group")', "#DIV/0!"],
  ['NUMBERVALUE("1.5",".decimal",NA())', "#N/A"]
] as const)("uses the first separator characters in %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Numbers", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});

it("recalculates referenced separators and dependent balances", () => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Numbers", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "1.234,5" } },
    { row: 0, column: 1, value: { kind: "string", value: ",;" } },
    { row: 0, column: 2, value: { kind: "string", value: ".;" } },
    { row: 0, column: 3, formula: "=NUMBERVALUE(A1,B1,C1)", value: { kind: "blank" } },
    { row: 0, column: 4, formula: "=10000+IFERROR(D1,0)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.slice(3).map(cell => cell.value)).toEqual([
    { kind: "number", value: 1234.5 },
    { kind: "number", value: 11234.5 }
  ]);
});
