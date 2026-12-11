import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

function calculate(source: string) {
  const parsed = parseExpression(`=${source}`, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/BINOM.xlsx, NEGBINOM.DIST sheet.
it.each(["TRUE", "FALSE", "1=1", "1=0"])("validates Excel counts and probability with cumulative=%s", cumulative => {
  for (const args of ["5,0,0.5", "-2,10,0.3", "2,10,1", "2,10,0", "2,10,-0.1", "2,10,1.1", "2,-1,0.5", "2,0.9,0.5", "-0.1,10,0.5"]) {
    expect(calculate(`_xlfn.NEGBINOM.DIST(${args},${cumulative})`), args).toEqual({ kind: "error", value: "#NUM!" });
  }
});

it.each([
  ["2,10,0.5,TRUE", 0.019287109375],
  ["2,10,0.5,FALSE", 0.013427734375],
  ["2.99,10.99,0.5,TRUE", 0.019287109375],
  ["2.99,10.99,0.5,FALSE", 0.013427734375],
  ["1.2,2.7,0.1,TRUE", 0.028],
  ["0,1,0.5,TRUE", 0.5],
  ["0,1,0.5,FALSE", 0.5],
  ['"2","10","0.5",TRUE', 0.019287109375],
  ["0,TRUE,0.5,TRUE", 0.5]
] as const)("calculates Excel NEGBINOM.DIST(%s)", (args, expected) => {
  expect(calculate(`_xlfn.NEGBINOM.DIST(${args})`)).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
});

it.each([
  ['"invalid",10,0.5,TRUE', "#VALUE!"],
  ["1/0,10,0.5,TRUE", "#DIV/0!"],
  ["2,1/0,0.5,FALSE", "#DIV/0!"],
  ["2,10,NA(),TRUE", "#N/A"],
  ["2,10,0.5,1/0", "#DIV/0!"]
])("preserves argument errors in NEGBINOM.DIST(%s)", (args, expected) => {
  expect(calculate(`_xlfn.NEGBINOM.DIST(${args})`)).toEqual({ kind: "error", value: expected });
});

it.each([
  ["R.PNBINOM(5,0,0.5)", 1],
  ["R.PNBINOM(-2,10,0.3)", 0],
  ["R.PNBINOM(2,10,1)", 1],
  ["R.DNBINOM(0,10,1)", 1],
  ["R.DNBINOM(0,0.5,0.25)", 0.5]
] as const)("preserves the native contract of %s", (formula, expected) => {
  expect(calculate(`_xlfngnumeric.${formula}`)).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
});
