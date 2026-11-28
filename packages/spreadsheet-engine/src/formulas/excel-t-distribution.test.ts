import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

function calculate(source: string, cumulative = true) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 2 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 2.9 } },
    { row: 0, column: 1, value: { kind: "boolean", value: cumulative } },
    { row: 0, column: 2, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells.find(cell => cell.column === 2)!.value;
}

it.each([
  ["=1-_xlfn.T.DIST(3.7,2.9,TRUE)", true, 0.0329533550971833],
  ["=_xlfn.T.DIST(3,5.2,TRUE)", true, 0.9849503760512687],
  ["=_xlfn.T.DIST(3.7,2.9,FALSE)", false, 1 / (3.7 ** 2 + 2) ** 1.5],
  ["=1-_xlfn.T.DIST(3.7,A1,B1)", true, 0.0329533550971833],
  ["=_xlfn.T.DIST(3.7,A1,B1)", false, 1 / (3.7 ** 2 + 2) ** 1.5],
  ["=1-_xlfn.T.DIST(3.7,2,TRUE)", true, 0.0329533550971833]
] as const)("truncates Excel degrees of freedom in %s (cumulative=%s)", (source, cumulative, expected) => {
  const result = calculate(source, cumulative);
  expect(result.kind).toBe("number");
  if (result.kind === "number") expect(result.value).toBeCloseTo(expected, 13);
});

it.each([
  ["=_xlfn.T.DIST(3,0.9,TRUE)", "#NUM!"],
  ["=_xlfn.T.DIST(3,0.9,FALSE)", "#NUM!"],
  ["=_xlfn.T.DIST(3,-2.9,TRUE)", "#NUM!"],
  ["=_xlfn.T.DIST(3,1/0,TRUE)", "#DIV/0!"]
])("preserves errors in %s", (source, value) => {
  expect(calculate(source)).toEqual({ kind: "error", value });
});

it("keeps fractional degrees of freedom for native R functions", () => {
  const result = calculate("=1-_xlfngnumeric.R.PT(3.7,2.9)");
  expect(result.kind).toBe("number");
  if (result.kind === "number") expect(result.value).toBeCloseTo(0.01814577715, 10);
});
