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
  ['INDEX(WRAPCOLS({1,2,3},2,"pad"),1,2)', 3],
  ['INDEX(WRAPROWS({1;2;3},2,"pad"),2,1)', 3],
  ['INDEX(WRAPROWS({1,2,3},2,"pad"),2,2)', "pad"],
  ['INDEX(WRAPCOLS({1;2;3},2),2,2)', "#N/A"],
  ['SUM(WRAPCOLS({1,2,3},1))', 6],
  ['SUM(WRAPROWS({1;2;3},1))', 6],
  ['INDEX(WRAPROWS({1,2,3},2.9),2,1)', 3],
  ['INDEX(WRAPROWS({1,#DIV/0!,3},2),1,1)', 1],
  ['INDEX(WRAPROWS({1,#DIV/0!,3},2),1,2)', "#DIV/0!"],
  ['INDEX(WRAPCOLS({TRUE,"text",3},2),1,1)', true],
  ['INDEX(WRAPCOLS({TRUE,"text",3},2),2,1)', "text"],
  ['WRAPCOLS({1,2},0)', "#NUM!"],
  ['WRAPROWS({1,2},0.5)', "#NUM!"],
  ['WRAPROWS({1,2},-2)', "#NUM!"],
  ['WRAPCOLS({1,2;3,4},2)', "#VALUE!"],
  ['WRAPROWS({1,2;3,4},2)', "#VALUE!"],
  ['WRAPROWS({1,2},"bad")', "#VALUE!"],
  ['WRAPROWS({1,2},NA())', "#N/A"],
  ['WRAPROWS()', "#N/A"],
  ['WRAPROWS({1,2})', "#N/A"],
  ['WRAPROWS({1,2},2,0,0)', "#N/A"]
])("calculates %s", (formula, value) => {
  expect(calculate(`=${formula}`)).toEqual({ kind: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : value.startsWith("#") ? "error" : "string", value });
});

it.each(["WRAPCOLS", "WRAPROWS"])("round trips %s through native syntax", name => {
  const position = { sheet: "s", row: 0, column: 0 };
  const formula = `=_xlfn.${name}(A1:C1,2)`;
  const parsed = parseExpression(formula, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid formula");
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(internal).toBe(`=${name}(A1:C1,2)`);
  const reparsed = parseExpression(internal, { position });
  if (!reparsed.ok) throw new Error("Invalid native formula");
  expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe(formula);
});

it("bounds padded allocations before constructing arrays", () => {
  expect(() => calculate("=WRAPCOLS({1,2,3},1000000)")).toThrow(/array limit/);
});

it("charges generated cells to the work budget", () => {
  expect(() => calculate("=WRAPROWS({1,2,3},100)", { ...context, limits: { ...context.limits, workbookWork: 80 } }))
    .toThrow(/work limit/);
});

it("checks cancellation during array generation", () => {
  let checks = 0;
  const signal = { throwIfAborted() { if (++checks === 50) throw new Error("cancel wrap"); } } as AbortSignal;
  expect(() => calculate("=WRAPROWS({1,2,3},100)", { ...context, signal })).toThrow("cancel wrap");
});
