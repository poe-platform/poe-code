import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000, workbookWork: 10000 }
};
function calculate(formula: string, ctx = context) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 6, formula: `=${formula}`, value: { kind: "blank" } },
    ...[1, 2, 3, 4, null, 6, 7, 8, 9].map((value, index) => ({
      row: Math.floor(index / 3), column: index % 3,
      value: value === null ? { kind: "blank" as const } : { kind: "number" as const, value }
    }))
  ] }] }, ctx, true).sheets[0]!.cells.find(cell => cell.column === 6)!.value;
}

it.each([
  ["INDEX(CHOOSECOLS(A1:C3,3,1,3),2,3)", 6],
  ["SUM(CHOOSECOLS(A1:C3,3,1,3))", 48],
  ["INDEX(CHOOSECOLS(A1:C3,-1,-2),3,2)", 8],
  ["INDEX(CHOOSEROWS(A1:C3,3,1,3),2,2)", 2],
  ["SUM(CHOOSEROWS(A1:C3,3,1,3))", 54],
  ["INDEX(CHOOSEROWS(A1:C3,-1,-2),2,3)", 6],
  ["INDEX(CHOOSECOLS(A1:C3,2),2,1)", 0],
  ["INDEX(CHOOSECOLS(A1:C3,{3,1},-2),3,2)", 7],
  ["INDEX(CHOOSEROWS(A1:C3,{3;1},-2),2,2)", 2],
  ['SUM(CHOOSECOLS(A1:C3,"1",TRUE,2.9,-1.9))', 52],
  ["CHOOSECOLS(42,1)", 42],
  ["SUM(A1:C3)", 40]
])("selects values for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it.each([
  ["CHOOSECOLS(A1:C3,0)", "#VALUE!"], ["CHOOSEROWS(A1:C3,4)", "#VALUE!"],
  ["CHOOSECOLS(A1:C3,-4)", "#VALUE!"], ["CHOOSEROWS(A1:C3,-4)", "#VALUE!"],
  ["CHOOSECOLS(A1:C3,0.9)", "#VALUE!"], ["CHOOSEROWS(A1:C3,-0.9)", "#VALUE!"],
  ['CHOOSECOLS(A1:C3,"bad")', "#VALUE!"], ["CHOOSECOLS(A1:C3,)", "#VALUE!"],
  ["CHOOSECOLS(A1:C3,1,NA())", "#N/A"], ["CHOOSEROWS(1/0,1)", "#DIV/0!"],
  ["CHOOSECOLS()", "#VALUE!"], ["CHOOSEROWS(A1:C3)", "#VALUE!"]
])("rejects invalid selections in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it.each(["CHOOSECOLS", "CHOOSEROWS"])("round trips %s through native formula syntax", name => {
  const position = { sheet: "s", row: 0, column: 6 };
  const source = `=_xlfn.${name}(A1:C3,3,1,-1)`;
  const parsed = parseExpression(source, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid formula");
  const native = serializeExpression(parsed.document, gnumericGrammar, false, true);
  expect(native).toBe(`=${name}(A1:C3,3,1,-1)`);
  const reparsed = parseExpression(native, { position });
  if (!reparsed.ok) throw new Error("Invalid native formula");
  expect(serializeExpression(reparsed.document, excelGrammar, false, true)).toBe(source);
});

it("bounds repeated selection output before allocating it", () => {
  expect(() => calculate("SUM(CHOOSECOLS(A1:A60,1,1))")).toThrow(/array limit/);
  expect(() => calculate("SUM(CHOOSEROWS(A1:BH1,1,1))")).toThrow(/array limit/);
});

it("charges selected cells to the calculation work budget", () => {
  expect(() => calculate("SUM(CHOOSECOLS(A1:A90,1))", {
    ...context, limits: { ...context.limits, workbookWork: 80 }
  })).toThrow(/work limit/);
});
