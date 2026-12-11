import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function evaluate(formula: string) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, value: { kind: "boolean", value: true } },
    { row: 1, column: 0, value: { kind: "boolean", value: false } },
    { row: 2, column: 0, formula: "=TRUE()", value: { kind: "blank" } },
    { row: 0, column: 1, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
}

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// MATH_AND_TRIGONOMETRY/SERIESSUM.xlsx, Sheet1!F7:G7.
it.each(["TRUE", "FALSE", "TRUE()", "FALSE()", "1=1", "1=2", "A1", "A2", "A3"])(
  "rejects logical SERIESSUM arguments from %s", operand => {
    for (const args of [`${operand},0,1`, `2,${operand},1`, `2,0,${operand}`]) {
      expect(evaluate(`=SERIESSUM(${args},{1,2,3})`)).toEqual({ kind: "error", value: "#VALUE!" });
    }
  }
);

it.each([
  ["=SERIESSUM(1,0,1,{1,2,3})", 6],
  ["=SERIESSUM(2,0,1,{1,2,3})", 17],
  ["=SERIESSUM(-1,0,2,{1,2,3})", 6],
  ["=SERIESSUM(0.5,1,2,{2,2,2})", 1.3125],
  ["=ABS(TRUE)", 1], ["=ABS(A1)", 1], ["=ABS(FALSE)", 0]
] as const)("preserves numeric calculation and shared coercion: %s", (formula, value) => {
  expect(evaluate(formula)).toEqual({ kind: "number", value });
});

it.each([
  ['=SERIESSUM("invalid",0,1,{1,2,3})', "#VALUE!"],
  ["=SERIESSUM(2,0,1,{1,TRUE,3})", "#VALUE!"],
  ["=SERIESSUM(NA(),0,1,{1,2,3})", "#N/A"],
  ["=SERIESSUM(2,NA(),1,{1,2,3})", "#N/A"],
  ["=SERIESSUM(2,0,NA(),{1,2,3})", "#N/A"],
  ["=SERIESSUM(2,0,1,{1,#DIV/0!,3})", "#DIV/0!"]
] as const)("preserves argument errors: %s", (formula, value) => {
  expect(evaluate(formula)).toEqual({ kind: "error", value });
});
