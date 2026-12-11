import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(source: string, grammar = excelGrammar) {
  const parsed = parseExpression(source, { grammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: -3.2 } },
    { row: 0, column: 1, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
}

// Excel requires x > 0, including intervals where Gamma(x) is positive.
it.each(["GAMMALN", "GAMMALN.PRECISE", "_xlfn.GAMMALN.PRECISE"])("enforces the Excel %s domain", name => {
  for (const input of ["-3.2", "-1.5", "-5.5", "-0.5", "-1", "0", "-0", "A1", '"-3.2"']) {
    expect(calculate(`=${name}(${input})`), input).toEqual({ kind: "error", value: "#NUM!" });
  }
  for (const [input, expected] of [[0.5, Math.log(Math.sqrt(Math.PI))], [1, 0], [5, Math.log(24)]] as const) {
    expect(calculate(`=${name}(${input})`)).toEqual({ kind: "number", value: expect.closeTo(expected, 12) });
  }
  expect(calculate(`=${name}(1/0)`)).toEqual({ kind: "error", value: "#DIV/0!" });
  expect(calculate(`=${name}("invalid")`)).toEqual({ kind: "error", value: "#VALUE!" });
  expect(calculate(`=IFERROR(${name}(A1),42)`)).toEqual({ kind: "number", value: 42 });
});

it("preserves negative GAMMA inputs and native GAMMALN extensions", () => {
  for (const name of ["GAMMA", "_xlfn.GAMMA"]) {
    expect(calculate(`=${name}(-3.2)`)).toEqual({ kind: "number", value: expect.closeTo(0.6890564120059791, 12) });
  }
  for (const grammar of [gnumericGrammar, odfGrammar]) {
    expect(calculate("=GAMMALN(-3.2)", grammar)).toEqual({ kind: "number", value: expect.closeTo(-0.37243213612996806, 12) });
  }
  expect(calculate("=_xlfngnumeric.GAMMALN(-3.2)")).toEqual({ kind: "number", value: expect.closeTo(-0.37243213612996806, 12) });
});

it.each(["GAMMALN", "_xlfn.GAMMALN.PRECISE", "_xlfngnumeric.GAMMALN", "_xlfn.GAMMA", "_xlfngnumeric.GAMMA"])("preserves live %s semantics through formula export", name => {
  const source = `=${name}(A1)`;
  const position = { sheet: "s", row: 0, column: 1 };
  const parsed = parseExpression(source, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  const reparsed = parseExpression(internal, { position });
  if (!reparsed.ok) throw new Error(reparsed.diagnostic.message);
  const exported = serializeExpression(reparsed.document, excelGrammar, false);
  expect(exported).toBe(source);
  expect(calculate(exported)).toEqual(calculate(source));
});
