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
const position = { sheet: "s", row: 0, column: 0 };

function calculate(source: string) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { ...position, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/T_DIST.xlsx; independently confirmed by scipy.stats.t.sf.
it.each(["", "_xlfn."])("calculates modern t tails with prefix '%s'", prefix => {
  for (const [formula, expected] of [
    ["T.DIST.RT(2,10)", 0.03669401738537018],
    ["T.DIST.RT(-2,10)", 0.9633059826146299],
    ["T.DIST.RT(0,10)", 0.5],
    ["T.DIST.2T(2,10)", 0.07338803477074037],
    ["T.DIST.2T(0,10)", 1],
    ["T.DIST.RT(2,10.9)", 0.03669401738537018],
    ["T.DIST.2T(2,10.9)", 0.07338803477074037]
  ] as const) {
    expect(calculate(`=${prefix}${formula}`), formula).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
  }
});

it.each(["T.DIST.RT", "T.DIST.2T"])("validates domains and propagates typed errors for %s", name => {
  for (const [args, value] of [
    ["2,0", "#NUM!"], ["2,0.9", "#NUM!"], ["2,-1", "#NUM!"],
    ['"bad",10', "#VALUE!"], ['2,"bad"', "#VALUE!"],
    ["1/0,10", "#DIV/0!"], ["2,NA()", "#N/A"]
  ]) expect(calculate(`=_xlfn.${name}(${args})`), args).toEqual({ kind: "error", value });
});

it("rejects negative two-tail inputs while preserving legacy and inverse controls", () => {
  expect(calculate("=T.DIST.2T(-2,10)")).toEqual({ kind: "error", value: "#NUM!" });
  expect(calculate("=TDIST(2,10,1)")).toEqual({ kind: "number", value: expect.closeTo(0.03669401738537018, 13) });
  expect(calculate("=_xlfn.T.INV.2T(0.1,10)")).toEqual({ kind: "number", value: expect.closeTo(1.8124611228107335, 10) });
  expect(calculate("=_xlfn.T.INV.2T(_xlfn.T.DIST.2T(2,10),10)"))
    .toEqual({ kind: "number", value: expect.closeTo(2, 10) });
});

it.each(["T.DIST.RT", "T.DIST.2T"])("exports %s with its standard Excel identity", name => {
  const parsed = parseExpression(`=${name}(A1,10)`, { position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(`=_xlfn.${name}(A1,10)`);
});
