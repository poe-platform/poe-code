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
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, ctx, true).sheets[0]!.cells[0]!.value;
}

it.each([
  ['INDEX(EXPAND({1,2;3,4},3,3,"pad"),3,3)', { kind: "string", value: "pad" }],
  ["INDEX(EXPAND({1,2;3,4},3,3),3,3)", { kind: "error", value: "#N/A" }],
  ["INDEX(EXPAND({1,2;3,4},3,3,),3,3)", { kind: "error", value: "#N/A" }],
  ["ROWS(EXPAND({1,2;3,4},4,5))", { kind: "number", value: 4 }],
  ["COLUMNS(EXPAND({1,2;3,4},4,5))", { kind: "number", value: 5 }],
  ["COLUMNS(EXPAND({1,2;3,4},4))", { kind: "number", value: 2 }],
  ["ROWS(EXPAND({1,2;3,4},,5))", { kind: "number", value: 2 }],
  ["INDEX(EXPAND({1,2;3,4},3,3),2,2)", { kind: "number", value: 4 }],
  ['INDEX(EXPAND({TRUE,"text";#DIV/0!,4},3,3),1,1)', { kind: "boolean", value: true }],
  ['INDEX(EXPAND({TRUE,"text";#DIV/0!,4},3,3),1,2)', { kind: "string", value: "text" }],
  ['INDEX(EXPAND({TRUE,"text";#DIV/0!,4},3,3),2,1)', { kind: "error", value: "#DIV/0!" }],
  ["INDEX(EXPAND(7,2,2,FALSE),2,2)", { kind: "boolean", value: false }],
  ["INDEX(EXPAND(7,2,2,0),2,2)", { kind: "number", value: 0 }],
  ["INDEX(EXPAND(7,2,2,1/0),1,1)", { kind: "number", value: 7 }],
  ["INDEX(EXPAND(7,2,2,1/0),2,2)", { kind: "error", value: "#DIV/0!" }],
  ['ROWS(EXPAND(7,"2.9",TRUE))', { kind: "number", value: 2 }]
])("calculates %s", (formula, expected) => expect(calculate(formula)).toEqual(expected));

it.each([
  ["EXPAND({1,2;3,4},1,2)", "#VALUE!"], ["EXPAND({1,2;3,4},2,1)", "#VALUE!"],
  ["EXPAND(1,0)", "#VALUE!"], ["EXPAND(1,-1)", "#VALUE!"],
  ["EXPAND(1,1048577)", "#VALUE!"], ["EXPAND(1,1,16385)", "#VALUE!"],
  ['EXPAND(1,"bad")', "#VALUE!"], ["EXPAND(1,NA())", "#N/A"],
  ["EXPAND(1,2,1/0)", "#DIV/0!"], ["EXPAND(1/0,2)", "#DIV/0!"],
  ["EXPAND()", "#N/A"], ["EXPAND(1,2,3,4,5)", "#N/A"]
])("rejects invalid arguments in %s", (formula, value) => expect(calculate(formula)).toEqual({ kind: "error", value }));

it("round trips Excel's live EXPAND formula through native syntax", () => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression('=_xlfn.EXPAND(A1:C3,4,4,"pad")', { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid formula");
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(internal).toBe('=EXPAND(A1:C3,4,4,"pad")');
  const reparsed = parseExpression(internal, { position });
  if (!reparsed.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe('=_xlfn.EXPAND(A1:C3,4,4,"pad")');
});

it("rejects oversized results before allocating and charges padding to the work budget", () => {
  expect(() => calculate("SUM(EXPAND(1,1048576,16384,0))")).toThrow("array limit");
  expect(() => calculate("SUM(EXPAND(1,100,1,0))", { ...context, limits: { ...context.limits, workbookWork: 80 } }))
    .toThrow("work limit");
});
