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
  ['TEXTJOIN(",",0,HSTACK({1,2;3,4},{5;6},{7;8}))', "1,2,5,7,3,4,6,8"],
  ['TEXTJOIN(",",0,VSTACK({1,2},{3,4;5,6}))', "1,2,3,4,5,6"],
  ['TEXTJOIN(",",0,HSTACK({"one";"two"},{1;2}))', "one,1,two,2"],
  ['INDEX(HSTACK(NA(),"kept"),1,2)', "kept"],
  ['INDEX(VSTACK(1/0,"kept"),2,1)', "kept"],
  ['INDEX(HSTACK(TRUE,"10"),1,2)', "10"]
])("retains order and text in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "string", value });
});

it.each([
  ["SUM(HSTACK({1;4;7},{3;6;9}))", 30],
  ["ROWS(HSTACK({1;4;7},{3;6}))", 3],
  ["COLUMNS(HSTACK({1;4;7},{3;6}))", 2],
  ["INDEX(VSTACK({1,2,3},{7,8,9}),2,2)", 8],
  ["ROWS(VSTACK({1,2},{3,4;5,6}))", 3],
  ["COLUMNS(VSTACK({1,2},{3,4;5,6}))", 2],
  ["INDEX(HSTACK(B1:B2,3),1,1)", 0],
  ["SUM(VSTACK(1,HSTACK(2,3)))", "#N/A"],
  ["INDEX(HSTACK({1;4;7},{3;6}),3,2)", "#N/A"],
  ["INDEX(VSTACK({1,2,3},{7,8}),2,3)", "#N/A"],
  ["INDEX(HSTACK(1/0,2),1,1)", "#DIV/0!"],
  ["HSTACK()", "#VALUE!"], ["VSTACK()", "#VALUE!"]
])("calculates %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it("preserves Boolean values", () => {
  expect(calculate("INDEX(VSTACK(TRUE,1),1,1)")).toEqual({ kind: "boolean", value: true });
});

it.each(["HSTACK", "VSTACK"])("round trips %s through native and Excel syntax", name => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression(`=_xlfn.${name}(B1:B3,C1:C2)`, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(internal).toBe(`=${name}(B1:B3,C1:C2)`);
  const reparsed = parseExpression(internal, { position });
  if (!reparsed.ok) throw new Error(reparsed.diagnostic.message);
  expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe(`=_xlfn.${name}(B1:B3,C1:C2)`);
});

it.each(["HSTACK(B1:B100,C1:C100)", "VSTACK(B1:C50,D1:E50)"])("bounds %s before allocating output", formula => {
  expect(() => calculate(`SUM(${formula})`)).toThrow(/array limit/);
});

it("charges padding to the calculation work budget", () => {
  expect(() => calculate("SUM(HSTACK(B1:B50,1,2))", {
    ...context, limits: { ...context.limits, cells: 200, workbookWork: 80 }
  })).toThrow(/work limit/);
});
