import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

function calculate(source: string) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, value: { kind: "string", value: " 10" } },
    { row: 1, column: 0, value: { kind: "blank" } },
    { row: 0, column: 1, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
}

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// MATH_AND_TRIGONOMETRY/BASE_DECIMAL.xlsx, issue_1618!C3/C5 and issue_1617!C3.
it.each([
  ['" 10"', 2], ['"    10"', 2], ['"10"', 2], ['""', 0],
  ["A1", 2], ["A2", 0], ["A3", 0]
] as const)("accepts Excel DECIMAL input %s", (input, expected) => {
  for (const name of ["DECIMAL", "_xlfn.DECIMAL"]) {
    expect(calculate(`=${name}(${input},2)`)).toEqual({ kind: "number", value: expected });
  }
});

it.each(['"10 "', '" 10  "', '"1 0"', '"2"'])("rejects invalid Excel DECIMAL digits %s", input => {
  expect(calculate(`=_xlfn.DECIMAL(${input},2)`)).toEqual({ kind: "error", value: "#NUM!" });
});

it("preserves radix validation and error propagation", () => {
  for (const radix of [1, 37]) {
    expect(calculate(`=DECIMAL(A2,${radix})`)).toEqual({ kind: "error", value: "#NUM!" });
  }
  expect(calculate("=DECIMAL(1/0,2)")).toEqual({ kind: "error", value: "#DIV/0!" });
  expect(calculate("=DECIMAL(A2,1/0)")).toEqual({ kind: "error", value: "#DIV/0!" });
  expect(calculate('=IFERROR(DECIMAL("10 ",2),42)')).toEqual({ kind: "number", value: 42 });
});

it("round trips Excel DECIMAL through the internal grammar", () => {
  const source = "=_xlfn.DECIMAL(A1,2)";
  const position = { sheet: "s", row: 0, column: 1 };
  const parsed = parseExpression(source, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const internal = parseExpression(serializeExpression(parsed.document, gnumericGrammar, false), { position });
  if (!internal.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(internal.document, excelGrammar, false)).toBe(source);
});
