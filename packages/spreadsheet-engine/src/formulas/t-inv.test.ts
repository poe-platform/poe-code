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

// At one degree of freedom, t is Cauchy: Q(p) = -cot(pi*p).
// For these extreme tails the correction to -1/(pi*p) is below binary64 precision.
it.each([
  ["_xlfn.T.INV(1E-300,1)", -3.183098861837907e299],
  ["_xlfn.T.INV(1E-200,1)", -3.183098861837907e199],
  ["_xlfn.T.INV(1E-300,1.9)", -3.183098861837907e299],
  ["_xlfn.T.INV(2E-309,1)", -1.5915494309189534e308],
  ["_xlfn.T.INV(0.25,1)", -1],
  ["_xlfn.T.INV(0.75,1)", 1],
  ["_xlfn.T.INV(0.5,1)", 0],
  ["_xlfn.T.INV(0.975,1.9)", 12.706204736174692],
  ["_xlfn.T.INV(0.975,10)", 2.2281388519862744],
  ["_xlfn.T.INV.2T(1E-300,1)", 6.366197723675814e299],
  ["TINV(1E-200,1.9)", 6.366197723675814e199],
  ["_xlfn.T.INV.2T(1,1)", 0],
  ["_xlfn.T.INV(0,1)", "#DIV/0!"],
  ["_xlfn.T.INV(0,1.9)", "#DIV/0!"],
  ["_xlfn.T.INV(0,TRUE)", "#DIV/0!"],
  ['_xlfn.T.INV(0,"1")', "#DIV/0!"],
  ["_xlfn.T.INV.2T(0,1)", "#DIV/0!"],
  ["_xlfn.T.INV.2T(0,1.9)", "#DIV/0!"],
  ["_xlfn.T.INV.2T(0,TRUE)", "#DIV/0!"],
  ['_xlfn.T.INV.2T(0,"1")', "#DIV/0!"],
  ["TINV(0,1)", "#DIV/0!"],
  ["TINV(0,1.9)", "#DIV/0!"],
  ["TINV(0,TRUE)", "#DIV/0!"],
  ['TINV(0,"1")', "#DIV/0!"],
  ["T.INV(0,1)", "#DIV/0!"],
  ["T.INV.2T(0,1)", "#DIV/0!"],
  ["_xlfn.T.INV(0,2)", "#NUM!"],
  ["_xlfn.T.INV(0,0.9)", "#NUM!"],
  ["_xlfn.T.INV.2T(0,2)", "#NUM!"],
  ["TINV(-0.1,1)", "#NUM!"],
  ['_xlfn.T.INV(0,"bad")', "#VALUE!"],
  ["_xlfn.T.INV.2T(0,NA())", "#N/A"],
  ["_xlfngnumeric.R.QT(0,1)", "#NUM!"],
  ["_xlfngnumeric.TINV(0,1)", "#NUM!"],
  ["_xlfngnumeric.R.QT(1E-300,1,FALSE)", 3.183098861837907e299],
  ["_xlfngnumeric.R.QT(LN(1E-300),1,TRUE,TRUE)", -3.183098861837907e299],
  ["_xlfngnumeric.R.QT(LN(1E-300),1,FALSE,TRUE)", 3.183098861837907e299],
  ["_xlfngnumeric.R.QT(-1E-300,1,TRUE,TRUE)", 3.183098861837907e299],
  ["_xlfngnumeric.R.QT(-1E-300,1,FALSE,TRUE)", -3.183098861837907e299],
  ["_xlfngnumeric.R.QT(0.975,1.9)", 4.527118077100317],
  ["_xlfn.T.INV(-0.1,1)", "#NUM!"],
  ["_xlfn.T.INV(1,1)", "#NUM!"],
  ["_xlfn.T.INV(1.1,1)", "#NUM!"],
  ["_xlfn.T.INV(1E-300,0.9)", "#NUM!"],
  ["_xlfn.T.INV(1E-300,0)", "#NUM!"],
  ['_xlfn.T.INV("bad",1)', "#VALUE!"],
  ["_xlfn.T.INV(1E-300,NA())", "#N/A"]
] as const)("evaluates %s without saturating finite quantiles", (source, expected) => {
  const parsed = parseExpression(`=${source}`, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
  if (typeof expected === "number") {
    expect(result.kind).toBe("number");
    if (result.kind === "number") {
      expect(Number.isFinite(result.value)).toBe(true);
      if (expected === 0) expect(result.value).toBe(0);
      else expect(Math.abs(result.value - expected)).toBeLessThanOrEqual(Math.abs(expected) * 4e-13);
    }
  } else expect(result).toEqual({ kind: "error", value: expected });
});
