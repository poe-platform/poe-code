import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000, workbookWork: 10000 }
};

function calculate(formula: string, ctx = context) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, ctx, true).sheets[0]!.cells[0]!.value;
}

it.each([
  ["SUM(SEQUENCE(2,3,10,2))", 90],
  ["SUM(SEQUENCE(3))", 6],
  ["SUM(SEQUENCE(,3,,2))", 9],
  ["SUM(SEQUENCE(2.9,3.1,0,-0.5))", -7.5],
  ['SUM(SEQUENCE("2",TRUE,3,0))', 6],
  ["SUM(SEQUENCE(2,,10))", 21],
  ["INDEX(SEQUENCE(2,3,10,2),2,3)", 20]
])("calculates %s", (formula, value) => {
  expect(calculate(`=${formula}`)).toEqual({ kind: "number", value });
});

it.each([
  ["SEQUENCE(0)", "#CALC!"], ["SEQUENCE(0.3)", "#CALC!"],
  ["SEQUENCE(-1)", "#VALUE!"], ["SEQUENCE(1,16385)", "#VALUE!"],
  ["SEQUENCE(1048577)", "#VALUE!"], ['SEQUENCE("bad")', "#VALUE!"],
  ["SEQUENCE(NA())", "#N/A"], ["SEQUENCE(2,1/0)", "#DIV/0!"],
  ["SEQUENCE(2,1,NA())", "#N/A"], ["SEQUENCE(2,1,1,1/0)", "#DIV/0!"],
  ["SEQUENCE()", "#N/A"], ["SEQUENCE(1,1,1,1,1)", "#N/A"]
])("propagates errors for %s", (formula, value) => {
  expect(calculate(`=${formula}`)).toEqual({ kind: "error", value });
});

it("round trips Excel's live SEQUENCE formula through internal syntax", () => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression("=_xlfn.SEQUENCE(2,3,10,2)", { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid formula");
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(internal).toBe("=SEQUENCE(2,3,10,2)");
  const reparsed = parseExpression(internal, { position });
  if (!reparsed.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe("=_xlfn.SEQUENCE(2,3,10,2)");
});

it("rejects requested array dimensions before allocating their cells", () => {
  expect(() => calculate("=SUM(SEQUENCE(1048576,16384))")).toThrow(/array limit/);
});

it("charges generated cells to the calculation work budget", () => {
  expect(() => calculate("=SUM(SEQUENCE(100))", { ...context, limits: { ...context.limits, workbookWork: 80 } }))
    .toThrow(/work limit/);
});

it("checks cancellation during array generation", () => {
  const controller = new AbortController();
  let checks = 0;
  const signal = { throwIfAborted() { if (++checks === 80) controller.abort(new Error("cancel sequence")); controller.signal.throwIfAborted(); } } as AbortSignal;
  expect(() => calculate("=SUM(SEQUENCE(100))", { ...context, signal })).toThrow("cancel sequence");
});
