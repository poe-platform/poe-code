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
const position = { sheet: "s", row: 0, column: 1 };

function calculate(source: string, grammar = excelGrammar) {
  const parsed = parseExpression(source, { grammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const formula = serializeExpression(parsed.document, gnumericGrammar, false, true);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: -8 } },
    { ...position, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells[1]!.value;
}

it.each([
  ["-8", "1/3", -2], ["-32", "1/5", -2], ["-128", "1/7", -2],
  ["-8", "-1/3", -0.5], ["-32", "-1/5", -0.5],
  ["-1", "1/49", -1], ["A1", "1/3", -2],
  ["-8", "2", 64], ["-8", "3", -512], ["8", "1/3", 2], ["-8", "0", 1]
])("calculates Excel powers of %s to %s", (base, exponent, expected) => {
  for (const formula of [`=POWER(${base},${exponent})`, `=(${base})^(${exponent})`]) {
    expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(expected, 12) });
  }
});

it.each(["0.5", "1/4", "2/3", "0.3333333333333332", "0.3333333333333334", "1e-20"])("rejects negative-base exponent %s", exponent => {
  for (const formula of [`=POWER(-8,${exponent})`, `=(-8)^(${exponent})`]) {
    expect(calculate(formula)).toEqual({ kind: "error", value: "#NUM!" });
  }
});

it("preserves native power domains and the optional native root argument", () => {
  for (const formula of ["=POWER(-8,1/3)", "=(-8)^(1/3)"]) {
    expect(calculate(formula, gnumericGrammar)).toEqual({ kind: "error", value: "#NUM!" });
  }
  expect(calculate("=_xlfngnumeric.POWER(-8,1/3)")).toEqual({ kind: "error", value: "#NUM!" });
  expect(calculate("=_xlfngnumeric.POWER(-8,1,3)")).toEqual({ kind: "number", value: -2 });
  expect(calculate("=POWER(-8,1,3)")).toEqual({ kind: "error", value: "#N/A" });
});

it.each([
  "=POWER(-8,1/3)", "=(-8)^(1/3)", "=POWER(A1,1/3)+1",
  "=2*((-8)^(1/3))", "=((-8)^(1/3))^2", "=SUMPRODUCT({-8,-27}^(1/3))",
  "=_xlfngnumeric.POWER(-8,1,3)"
])("preserves Excel formula identity through internal storage: %s", source => {
  const parsed = parseExpression(source, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const internal = serializeExpression(parsed.document, gnumericGrammar, false, true);
  const reopened = parseExpression(internal, { position });
  if (!reopened.ok) throw new Error(reopened.diagnostic.message);
  expect(serializeExpression(reopened.document, excelGrammar, false, true)).toBe(source);
});

it("keeps dependent arithmetic, array powers and error propagation", () => {
  expect(calculate("=POWER(A1,1/3)+1")).toEqual({ kind: "number", value: -1 });
  expect(calculate("=SUMPRODUCT({-8,-27}^(1/3))")).toEqual({ kind: "number", value: -5 });
  expect(calculate("=(-8)^(1/0)")).toEqual({ kind: "error", value: "#DIV/0!" });
  expect(calculate("=POWER(-8,1/0)")).toEqual({ kind: "error", value: "#DIV/0!" });
});

// Excel-saved POWER_issue_1828.xlsx B8:B10, independently verified in:
// https://github.com/ironcalc/IronCalc/pull/1828
it.each([["0.5", "-2000"], ["0.1", "-400"], ["-1E-200", "-3"]])(
  "distinguishes Excel negative-power overflow for %s to %s from native overflow", (base, exponent) => {
    for (const expression of [`POWER(${base},${exponent})`, `(${base})^(${exponent})`]) {
      expect(calculate(`=${expression}`)).toEqual({ kind: "error", value: "#DIV/0!" });
      expect(calculate(`=ERROR.TYPE(${expression})`)).toEqual({ kind: "number", value: 2 });
      expect(calculate(`=IFERROR(${expression},42)`)).toEqual({ kind: "number", value: 42 });
      expect(calculate(`=IFERROR(ERROR.TYPE(${expression}),99)`)).toEqual({ kind: "number", value: 2 });
      expect(calculate(`=${expression}`, gnumericGrammar)).toEqual({ kind: "error", value: "#NUM!" });
    }
    expect(calculate(`=_xlfngnumeric.POWER(${base},${exponent})`)).toEqual({ kind: "error", value: "#NUM!" });
  }
);

it.each([
  ["10", "400", "#NUM!"], ["-4", "0.5", "#NUM!"], ["-4", "-0.5", "#NUM!"],
  ["0", "0", "#NUM!"], ["0", "-1", "#DIV/0!"]
])("preserves Excel power errors for %s to %s", (base, exponent, expected) => {
  for (const formula of [`=POWER(${base},${exponent})`, `=(${base})^(${exponent})`]) {
    expect(calculate(formula)).toEqual({ kind: "error", value: expected });
  }
});

it("preserves finite negative powers and underflow", () => {
  for (const expression of ["POWER(2,-2)", "2^(-2)"]) {
    expect(calculate(`=${expression}`)).toEqual({ kind: "number", value: 0.25 });
    expect(calculate(`=IFERROR(${expression},42)`)).toEqual({ kind: "number", value: 0.25 });
  }
  for (const formula of ["=POWER(0.5,2000)", "=0.5^2000", "=POWER(2,-2000)", "=2^(-2000)"]) {
    expect(calculate(formula)).toEqual({ kind: "number", value: 0 });
  }
});
