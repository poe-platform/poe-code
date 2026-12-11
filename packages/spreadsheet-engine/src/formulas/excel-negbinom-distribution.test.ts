import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 }
};

function calculate(source: string, cumulative = true) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 3 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1.2 } },
    { row: 0, column: 1, value: { kind: "number", value: 2.7 } },
    { row: 0, column: 2, value: { kind: "boolean", value: cumulative } },
    { row: 0, column: 3, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells.find(cell => cell.column === 3)!.value;
}

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/BINOM.xlsx, NEGBINOM.DIST!E4:E8.
it.each([
  ["=_xlfn.NEGBINOM.DIST(1.2,2.7,0.1,TRUE)", true, 0.028],
  ["=_xlfn.NEGBINOM.DIST(2,10.99,0.5,TRUE)", true, 0.019287109375],
  ["=_xlfn.NEGBINOM.DIST(2,10,0.5,TRUE)", true, 0.019287109375],
  ["=_xlfn.NEGBINOM.DIST(2.99,10,0.5,TRUE)", true, 0.019287109375],
  ["=_xlfn.NEGBINOM.DIST(1.2,2.7,0.1,FALSE)", false, 0.018],
  ["=_xlfn.NEGBINOM.DIST(2.99,10.99,0.5,FALSE)", false, 0.013427734375],
  ["=_xlfn.NEGBINOM.DIST(1,2,0.1,FALSE)", false, 0.018],
  ["=_xlfn.NEGBINOM.DIST(A1,B1,0.1,C1)", true, 0.028],
  ["=_xlfn.NEGBINOM.DIST(A1,B1,0.1,C1)", false, 0.018],
  ["=_xlfn.NEGBINOM.DIST(0.9,2.7,0.1,FALSE)", false, 0.01]
] as const)("truncates Excel counts in %s (cumulative=%s)", (source, cumulative, expected) => {
  const result = calculate(source, cumulative);
  expect(result.kind).toBe("number");
  if (result.kind === "number") expect(result.value).toBeCloseTo(expected, 13);
});

it.each([
  ["=_xlfn.NEGBINOM.DIST(-0.1,2.7,0.1,TRUE)", "#NUM!"],
  ["=_xlfn.NEGBINOM.DIST(1.2,0.9,0.1,FALSE)", "#NUM!"],
  ["=_xlfn.NEGBINOM.DIST(1.2,2.7,0,TRUE)", "#NUM!"],
  ["=_xlfn.NEGBINOM.DIST(1.2,2.7,1,FALSE)", "#NUM!"],
  ["=_xlfn.NEGBINOM.DIST(1.2,-2.7,0.1,TRUE)", "#NUM!"],
  ["=_xlfn.NEGBINOM.DIST(1.2,2.7,1.1,FALSE)", "#NUM!"],
  ["=_xlfn.NEGBINOM.DIST(1.2,2.7,-0.1,TRUE)", "#NUM!"],
  ['=_xlfn.NEGBINOM.DIST("invalid",2.7,0.1,TRUE)', "#VALUE!"],
  ['=_xlfn.NEGBINOM.DIST(1.2,"invalid",0.1,FALSE)', "#VALUE!"],
  ["=_xlfn.NEGBINOM.DIST(1/0,2.7,0.1,TRUE)", "#DIV/0!"],
  ["=_xlfn.NEGBINOM.DIST(1.2,1/0,0.1,FALSE)", "#DIV/0!"]
])("preserves typed errors in %s", (source, value) => {
  expect(calculate(source)).toEqual({ kind: "error", value });
});

it.each([
  ["=_xlfngnumeric.R.PNBINOM(1.2,2.7,0.1)", 0.006843749740343252],
  ["=_xlfngnumeric.R.PNBINOM(2,10.99,0.5)", 0.011291994867399627],
  ["=_xlfngnumeric.R.DNBINOM(1.2,2.7,0.1)", 0],
  ["=_xlfngnumeric.R.DNBINOM(1,2.7,0.1)", 2.7 * 0.1 ** 2.7 * 0.9],
  ["=NEGBINOMDIST(1.2,2.7,0.1)", 0.018]
] as const)("retains native and legacy semantics in %s", (source, expected) => {
  const result = calculate(source);
  expect(result.kind).toBe("number");
  if (result.kind === "number") expect(result.value).toBeCloseTo(expected, 13);
});
