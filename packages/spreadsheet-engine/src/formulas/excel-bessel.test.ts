import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

function calculate(source: string, grammar = excelGrammar) {
  const parsed = parseExpression(source, { grammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1.9 } },
    { row: 1, column: 0, value: { kind: "boolean", value: true } },
    { row: 2, column: 0, value: { kind: "boolean", value: false } },
    { row: 3, column: 0, value: { kind: "string", value: "1" } },
    { row: 0, column: 1, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
}

// Integer-order values from the Excel-calculated BESSEL reference workbook.
it.each([
  ["BESSELI", 0.56515909758194349],
  ["BESSELJ", 0.44005058567713012],
  ["BESSELK", 0.60190723166690574],
  ["BESSELY", -0.78121282095311972]
] as const)("uses integer orders for Excel %s", (name, expected) => {
  for (const order of ["1", "1.9", "1.999", "A1", '"1.9"']) {
    const value = calculate(`=${name}(1,${order})`);
    expect(value.kind).toBe("number");
    if (value.kind === "number") expect(value.value).toBeCloseTo(expected, 7);
  }
  expect(calculate(`=${name}(1,0.9)`)).toEqual(calculate(`=${name}(1,0)`));
  for (const order of ["-0.9", "-1", "-1.9"]) {
    expect(calculate(`=${name}(1,${order})`)).toEqual({ kind: "error", value: "#NUM!" });
  }
  expect(calculate(`=${name}(1,1/0)`)).toEqual({ kind: "error", value: "#DIV/0!" });
  expect(calculate(`=${name}(1,"invalid")`)).toEqual({ kind: "error", value: "#VALUE!" });
});

it("retains the native fractional-order Bessel calculation", () => {
  const value = calculate("=_xlfngnumeric.BESSELK(1,1.9)");
  expect(value.kind).toBe("number");
  if (value.kind === "number") expect(value.value).toBeCloseTo(1.4360760747982542, 12);
});

it.each(["BESSELI", "BESSELJ", "BESSELK", "BESSELY"])("round trips Excel and native %s names", name => {
  for (const source of [`=${name}(1,A1)`, `=_xlfngnumeric.${name}(1,A1)`]) {
    const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 1 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const internal = serializeExpression(parsed.document, gnumericGrammar, false);
    const reparsed = parseExpression(internal, { position: { sheet: "s", row: 0, column: 1 } });
    if (!reparsed.ok) throw new Error("Invalid internal formula");
    expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe(source);
  }
});

for (const name of ["BESSELI", "BESSELJ", "BESSELK", "BESSELY"]) {
  it(`${name} rejects boolean arguments while accepting numeric text`, () => {
    for (const argument of ["TRUE", "FALSE", "A2", "A3", "1=1"]) {
      expect(calculate(`=${name}(${argument},1)`)).toEqual({ kind: "error", value: "#VALUE!" });
      expect(calculate(`=${name}(1,${argument})`)).toEqual({ kind: "error", value: "#VALUE!" });
    }
    for (const argument of ['"1"', "A4"]) {
      expect(calculate(`=${name}(${argument},1)`)).toEqual(calculate(`=${name}(1,1)`));
      expect(calculate(`=${name}(1,${argument})`)).toEqual(calculate(`=${name}(1,1)`));
    }
    expect(calculate(`=_xlfngnumeric.${name}(A2,1)`)).toEqual(calculate(`=${name}(1,1)`));
    expect(calculate(`=${name}(#N/A,1)`)).toEqual({ kind: "error", value: "#N/A" });
  });

  it.each([0.9, 1.9, 2.9])(`${name} truncates Excel orders without changing native orders: %s`, order => {
    expect(calculate(`=${name}(1,${order})`)).toEqual(calculate(`=${name}(1,${Math.trunc(order)})`));
    expect(calculate(`=${name}(1,${order})`, gnumericGrammar)).not.toEqual(calculate(`=${name}(1,${order})`));
  });
}
