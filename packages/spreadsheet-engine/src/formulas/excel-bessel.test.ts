import { expect, it } from "vitest";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }
};
function calculate(source: string, grammar = excelGrammar) {
  const parsed = parseExpression(source, { grammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells[0]!.value;
}
for (const name of ["BESSELI", "BESSELJ", "BESSELK", "BESSELY"]) {
  it(`${name} retains its Excel name when exported`, () => {
    const position = { sheet: "s", row: 0, column: 0 };
    const parsed = parseExpression(`=${name}(1,1.9)`, { grammar: excelGrammar, position });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const internal = parseExpression(serializeExpression(parsed.document, gnumericGrammar, false), { position });
    if (!internal.ok) throw new Error("Invalid internal formula");
    expect(serializeExpression(internal.document, excelGrammar, false)).toBe(`=${name}(1,1.9)`);
  });
  it.each([0.9, 1.9, 2.9])(`${name} truncates Excel orders: %s`, order => {
    expect(calculate(`=${name}(1,${order})`)).toEqual(calculate(`=${name}(1,${Math.trunc(order)})`));
    expect(calculate(`=${name}(1,${order})`, gnumericGrammar)).not.toEqual(calculate(`=${name}(1,${order})`));
  });
  it.each([-1.9, -0.9])(`${name} rejects negative Excel orders: %s`, order => {
    expect(calculate(`=${name}(1,${order})`)).toEqual({ kind: "error", value: "#NUM!" });
  });
  it(`${name} coerces numeric text and propagates errors`, () => {
    expect(calculate(`=${name}(1,"1.9")`)).toEqual(calculate(`=${name}(1,1)`));
    expect(calculate(`=${name}(1,"bad")`)).toEqual({ kind: "error", value: "#VALUE!" });
    expect(calculate(`=${name}(1,1/0)`)).toEqual({ kind: "error", value: "#DIV/0!" });
  });
}
