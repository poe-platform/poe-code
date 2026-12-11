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

// Fixed probabilities from IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/F_DIST.xlsx, with integer-degree quantiles
// independently checked using SciPy f.ppf. Do not derive probabilities with F.DIST.
it.each([
  ["_xlfn.F.INV(0.4733220523344033,2.4,3)", 0.8],
  ["_xlfn.F.INV(0.40509259259259256,4,2.4)", 0.8753979410454287],
  ["F.INV(0.4733220523344033,2.4,3.9)", 0.8],
  ["F.INV(0.4733220523344033,2,3)", 0.8],
  ["F.INV(0.40509259259259256,4,2)", 0.8753979410454287],
  ["F.INV(0.5,0.9,3)", "#NUM!"],
  ["F.INV(0.5,3,0.9)", "#NUM!"],
  ["F.INV(0.5,0,3)", "#NUM!"],
  ["F.INV(0.5,3,-2.4)", "#NUM!"],
  ["F.INV(-0.1,2,3)", "#NUM!"],
  ["F.INV(1.1,2,3)", "#NUM!"],
  ["F.INV(0,2.4,3)", 0],
  ['F.INV("bad",2,3)', "#VALUE!"],
  ['F.INV(0.5,"bad",3)', "#VALUE!"],
  ["F.INV(0.5,2,NA())", "#N/A"],
  ["F.INV(1/0,2,3)", "#DIV/0!"],
  ["F.INV(0.5,2)", "#N/A"],
  ["F.INV(0.5,2,3,TRUE)", "#N/A"],
  ["_xlfn.F.INV.RT(0.5266779476655967,2.4,3.9)", 0.8],
  ["_xlfn.F.INV.RT(0.5949074074074074,4,2.4)", 0.8753979410454287],
  ["_xlfngnumeric.R.QF(0.4733220523344033,2.4,3)", 0.8582933565397783],
  ["_xlfngnumeric.R.QF(0.40509259259259256,4,2.4)", 0.8390706803401027],
  ["_xlfngnumeric.R.QF(0.5,0.9,3)", 0.5312100456009983],
  ["_xlfngnumeric.R.QF(0.5266779476655967,2.4,3,FALSE)", 0.8582933565397783],
  ["_xlfngnumeric.R.QF(LN(0.4733220523344033),2.4,3,TRUE,TRUE)", 0.8582933565397783]
] as const)("evaluates %s with the correct degree semantics", (source, expected) => {
  const parsed = parseExpression(`=${source}`, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
  expect(result).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) } : { kind: "error", value: expected });
});

it.each([
  ["_xlfn.F.INV(0.5,2.4,3)", "F.INV"],
  ["_xlfngnumeric.R.QF(0.5,2.4,3)", "R.QF"],
  ["_xlfngnumeric.R.QF(0.5,2.4,3,FALSE,TRUE)", "R.QF"]
])("preserves formula identity for %s", (source, name) => {
  const parsed = parseExpression(`=${source}`, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(parsed.document.root).toMatchObject({ kind: "call", name });
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(`=${source}`);
});
