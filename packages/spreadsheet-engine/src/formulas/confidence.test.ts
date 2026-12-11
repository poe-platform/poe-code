import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(source: string) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells[0]!.value;
}

for (const name of ["CONFIDENCE", "_xlfn.CONFIDENCE.NORM"]) {
  it.each([-1, -0.5, 0, 0.5, 0.999999])(`${name} rejects sample size %s with NUM`, size => {
    expect(calculate(`=${name}(0.05,1,${size})`)).toEqual({ kind: "error", value: "#NUM!" });
  });

  it.each([
    [1, 1.959963984540054],
    [1.9, 1.959963984540054],
    [100, 0.1959963984540054],
    [100.9, 0.1959963984540054]
  ])(`${name} preserves normal confidence for sample size %s`, (size, expected) => {
    expect(calculate(`=${name}(0.05,1,${size})`)).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
  });
}

it.each([
  ["=_xlfn.CONFIDENCE.T(0.05,1,0)", "#NUM!"],
  ["=_xlfn.CONFIDENCE.T(0.05,1,0.999999)", "#NUM!"],
  ["=_xlfn.CONFIDENCE.T(0.05,1,1)", "#DIV/0!"],
  ["=_xlfn.CONFIDENCE.T(0.05,1,1.9)", "#DIV/0!"],
  ["=_xlfn.CONFIDENCE.NORM(0.05,0,100)", "#NUM!"],
  ["=_xlfn.CONFIDENCE.NORM(0.05,1,NA())", "#N/A"]
])("preserves errors in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});
