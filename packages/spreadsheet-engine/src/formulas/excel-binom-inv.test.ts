import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }
};

function calculate(source: string) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 10.9999 } },
    { row: 0, column: 1, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
}

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/BINOM.xlsx, BINOM.INV!D17:D18.
it.each([
  ["10.0001,0.7,0.8", 8], ["10.9999,0.7,0.8", 8], ["10,0.7,0.8", 8],
  ["A1,0.7,0.8", 8], ['"10.9999",0.7,0.8', 8], ["0.9,0.7,0.8", 0]
] as const)("truncates Excel BINOM.INV trials: %s", (args, value) => {
  expect(calculate(`=_xlfn.BINOM.INV(${args})`)).toEqual({ kind: "number", value });
});

it.each([
  ["10.9,0,0.8", "#NUM!"], ["10.9,1,0.8", "#NUM!"],
  ["10.9,0.7,0", "#NUM!"], ["10.9,0.7,1", "#NUM!"],
  ["-1.5,0.7,0.8", "#NUM!"], ["10.9,-0.1,0.8", "#NUM!"],
  ["10.9,1.1,0.8", "#NUM!"], ["10.9,0.7,-0.1", "#NUM!"], ["10.9,0.7,1.1", "#NUM!"],
  ['"invalid",0.7,0.8', "#VALUE!"], ["1/0,0.7,0.8", "#DIV/0!"],
  ["10.9,1/0,0.8", "#DIV/0!"], ["10.9,0.7,1/0", "#DIV/0!"],
  ["10,0.7", "#N/A"], ["10,0.7,0.8,TRUE", "#N/A"]
])("preserves Excel BINOM.INV errors: %s", (args, value) => {
  expect(calculate(`=_xlfn.BINOM.INV(${args})`)).toEqual({ kind: "error", value });
});

it.each(["10.0001", "10.9999", "A1"])("keeps native R.QBINOM trial validation: %s", trials => {
  expect(calculate(`=_xlfngnumeric.R.QBINOM(0.8,${trials},0.7)`)).toEqual({ kind: "error", value: "#NUM!" });
});

it("preserves the native integer quantile", () => {
  expect(calculate("=_xlfngnumeric.R.QBINOM(0.8,10,0.7)")).toEqual({ kind: "number", value: 8 });
});

it.each([
  ["=_xlfn.BINOM.INV(8.9,0.4,0.3)", "BINOM.INV"],
  ["=_xlfngnumeric.R.QBINOM(0.3,8.9,0.4)", "R.QBINOM"]
])("keeps Excel and native quantiles distinct through serialization: %s", (source, name) => {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(parsed.document.root).toMatchObject({ kind: "call", name });
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(source);
});
