import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(source: string) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/CHISQ.xlsx, Sheet1!E3/E4.
it.each([
  ["_xlfn.CHISQ.DIST(8,3.34,TRUE)", 0.9539882943107687],
  ["_xlfn.CHISQ.DIST(12.3,7.2,FALSE)", 0.030107210682426052],
  ["_xlfn.CHISQ.DIST(8,3,TRUE)", 0.9539882943107687],
  ["_xlfn.CHISQ.DIST(12.3,7,FALSE)", 0.030107210682426052],
  ["CHISQ.DIST(8,3.34,1=1)", 0.9539882943107687],
  ["CHISQ.DIST(12.3,7.2,1=0)", 0.030107210682426052],
  ["_xlfn.CHISQ.DIST(0,2,TRUE)", 0],
  ["_xlfn.CHISQ.DIST(0,2,FALSE)", 0.5],
  ["_xlfn.CHISQ.DIST.RT(8,3.34)", 0.04601170568923137],
  ["_xlfngnumeric.R.PCHISQ(8,3.34)", 0.9406248266039202],
  ["_xlfngnumeric.R.DCHISQ(12.3,7.2)", 0.03228039895653527],
  ["_xlfngnumeric.R.PCHISQ(8,0.9)", 0.9961068082701322]
] as const)("calculates %s with its own degree semantics", (formula, expected) => {
  expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
});

it.each(["TRUE", "FALSE", "1=1", "1=0"])("validates Excel arguments with cumulative=%s", cumulative => {
  for (const args of ["8,0.9", "8,0", "8,-3.34", "-0.1,3", "8,10000000001"]) {
    expect(calculate(`_xlfn.CHISQ.DIST(${args},${cumulative})`), args).toEqual({ kind: "error", value: "#NUM!" });
  }
});

it.each([
  ['"bad",3,TRUE', "#VALUE!"],
  ['8,"bad",FALSE', "#VALUE!"],
  ["1/0,3,TRUE", "#DIV/0!"],
  ["8,NA(),FALSE", "#N/A"],
  ['8,3,"bad"', "#VALUE!"],
  ["8,3,1/0", "#DIV/0!"]
])("preserves typed errors in CHISQ.DIST(%s)", (args, value) => {
  expect(calculate(`_xlfn.CHISQ.DIST(${args})`)).toEqual({ kind: "error", value });
});
