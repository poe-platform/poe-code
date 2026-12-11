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
// xlsx/tests/calc_tests/STATISTICAL/F_DIST.xlsx, Sheet1!F2/F3.
it.each([
  ["_xlfn.F.DIST(0.8,2.4,3,TRUE)", 0.4733220523344033],
  ["_xlfn.F.DIST(0.7,4,2.4,FALSE)", 0.40509259259259256],
  ["_xlfn.F.DIST(0.8,2.4,3.9,TRUE)", 0.4733220523344033],
  ["_xlfn.F.DIST(0.7,4.9,2.4,FALSE)", 0.40509259259259256],
  ["_xlfn.F.DIST(0.8,2,3,TRUE)", 0.4733220523344033],
  ["_xlfn.F.DIST(0.7,4,2,FALSE)", 0.40509259259259256],
  ["F.DIST(0.8,2.4,3,1=1)", 0.4733220523344033],
  ["F.DIST(0.7,4,2.4,1=0)", 0.40509259259259256],
  ["_xlfn.F.DIST(0,2,3,TRUE)", 0],
  ["_xlfn.F.DIST(0,2,3,FALSE)", 1],
  ["_xlfn.F.DIST.RT(0.8,2.4,3)", 0.5266779476655967],
  ["_xlfngnumeric.R.PF(0.8,2.4,3)", 0.4526738381797544],
  ["_xlfngnumeric.R.DF(0.7,4,2.4)", 0.4323791465519679],
  ["_xlfngnumeric.R.PF(0.8,0.9,3)", 0.5777741122167819]
] as const)("calculates %s with its own degree semantics", (formula, expected) => {
  expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
});

it.each(["TRUE", "FALSE", "1=1", "1=0"])("validates Excel degrees with cumulative=%s", cumulative => {
  for (const args of ["0.8,0.9,3", "0.8,3,0.9", "0.8,0,3", "0.8,3,0", "0.8,-2,3", "0.8,3,-2", "-0.1,2,3", "0.8,10000000001,3", "0.8,3,10000000001"]) {
    expect(calculate(`_xlfn.F.DIST(${args},${cumulative})`), args).toEqual({ kind: "error", value: "#NUM!" });
  }
});

it.each([
  ['"bad",2,3,TRUE', "#VALUE!"],
  ['0.8,"bad",3,FALSE', "#VALUE!"],
  ['0.8,2,"bad",TRUE', "#VALUE!"],
  ["1/0,2,3,TRUE", "#DIV/0!"],
  ["0.8,NA(),3,FALSE", "#N/A"],
  ["0.8,2,NA(),FALSE", "#N/A"],
  ['0.8,2,3,"bad"', "#VALUE!"],
  ["0.8,2,3,1/0", "#DIV/0!"]
])("preserves typed errors in F.DIST(%s)", (args, value) => {
  expect(calculate(`_xlfn.F.DIST(${args})`)).toEqual({ kind: "error", value });
});
