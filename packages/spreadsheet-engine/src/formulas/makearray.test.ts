import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000 }
};

function calculate(expression: string, rows = 1, columns = 1, capabilities = context) {
  const parsed = parseExpression(expression, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{
    id: "array", kind: "array", expression: serializeExpression(parsed.document, gnumericGrammar, false),
    range: { startRow: 0, startColumn: 0, endRow: rows - 1, endColumn: columns - 1 }
  }] }] }, capabilities, true);
  return Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) =>
    book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value));
}

it.each([
  ["MAKEARRAY(3,3,LAMBDA(x,y,x*y))", [[1, 2, 3], [2, 4, 6], [3, 6, 9]]],
  ["MAKEARRAY(2,3,LAMBDA(x,y,x*10+y))", [[11, 12, 13], [21, 22, 23]]],
  ["LET(z,10,MAKEARRAY(2,3,LAMBDA(x,y,x*y+z)))", [[11, 12, 13], [12, 14, 16]]],
  ["LET(x,10,SUM(MAKEARRAY(1,2,LAMBDA(x,y,x+y)))+x)", [[15]]],
  ["MAKEARRAY(1,2,(LAMBDA(x,y,LAMBDA(z,z+1)(x*y))))", [[2, 3]]],
  ['MAKEARRAY("2.9",TRUE,LAMBDA(x,y,x*y))', [[1], [2]]],
  ["INDEX(MAKEARRAY(3,3,LAMBDA(x,y,x*y)),3,2)", [[6]]],
  ["ROWS(MAKEARRAY(2,3,LAMBDA(x,y,x*y)))", [[2]]],
  ["COLUMNS(MAKEARRAY(2,3,LAMBDA(x,y,x*y)))", [[3]]],
  ["SUM(MAKEARRAY(3,3,LAMBDA(x,y,x*y)))", [[36]]]
] as const)("evaluates %s with one-based coordinates and lexical scope", (expression, expected) => {
  expect(calculate(expression, expected.length, expected[0].length))
    .toEqual(expected.map(row => row.map(value => ({ kind: "number", value }))));
});

it.each<[string, CellValue[][]]>([
  ['MAKEARRAY(1,2,LAMBDA(x,y,IF(y=1,TRUE,"text")))', [[{ kind: "boolean", value: true }, { kind: "string", value: "text" }]]],
  ["MAKEARRAY(2,1,LAMBDA(x,y,1/(x-1)))", [[{ kind: "error", value: "#DIV/0!" }], [{ kind: "number", value: 1 }]]],
  ["MAKEARRAY(1,2,LAMBDA(x,y,B10))", [[{ kind: "number", value: 0 }, { kind: "number", value: 0 }]]]
])("preserves scalar result types: %s", (expression, expected) => {
  expect(calculate(expression, expected.length, expected[0]!.length)).toEqual(expected);
});

it.each([
  "MAKEARRAY(0,2,LAMBDA(x,y,x*y))", "MAKEARRAY(2,0,LAMBDA(x,y,x*y))",
  "MAKEARRAY(-1,2,LAMBDA(x,y,x*y))", "MAKEARRAY(2,-1,LAMBDA(x,y,x*y))",
  "MAKEARRAY(0.9,2,LAMBDA(x,y,x*y))", "MAKEARRAY(2,FALSE,LAMBDA(x,y,x*y))",
  'MAKEARRAY("oops",2,LAMBDA(x,y,x*y))', 'MAKEARRAY(2,"oops",LAMBDA(x,y,x*y))',
  "MAKEARRAY(,2,LAMBDA(x,y,x*y))", "MAKEARRAY(2,,LAMBDA(x,y,x*y))",
  "MAKEARRAY(1048577,1,LAMBDA(x,y,1))", "MAKEARRAY(1,16385,LAMBDA(x,y,1))",
  "MAKEARRAY(2,2)", "MAKEARRAY(2,2,LAMBDA(x,y,x*y),1)",
  "MAKEARRAY(2,2,42)", "MAKEARRAY(2,2,LAMBDA(x,x))",
  "MAKEARRAY(2,2,LAMBDA(x,y,z,x*y))", "MAKEARRAY(2,2,LAMBDA(x,X,x))",
  "MAKEARRAY(2,2,LAMBDA(1,y,y))", "MAKEARRAY(2,2,LAMBDA(S!x,y,y))"
])("rejects invalid dimensions or callbacks: %s", expression => {
  expect(calculate(expression)).toEqual([[{ kind: "error", value: "#VALUE!" }]]);
});

it.each([
  ["MAKEARRAY(#N/A,2,LAMBDA(x,y,1))", "#N/A"],
  ["MAKEARRAY(2,1/0,LAMBDA(x,y,1))", "#DIV/0!"],
  ["MAKEARRAY(1,1,LAMBDA(x,y,{1,2}))", "#CALC!"],
  ["MAKEARRAY(1,1,LAMBDA(x,y,B10:C10))", "#CALC!"]
])("propagates errors and rejects nested arrays: %s", (expression, value) => {
  expect(calculate(expression)).toEqual([[{ kind: "error", value }]]);
});

it("admits the result before invoking callbacks and charges each invocation to workbook work", () => {
  let calls = 0;
  const capabilities = { ...context, random: { next() { calls++; return 0.5; } } };
  expect(() => calculate("MAKEARRAY(10,11,LAMBDA(x,y,RAND()))", 1, 1, capabilities)).toThrow("array limit exceeded");
  expect(calls).toBe(0);
  expect(calculate("SUM(MAKEARRAY(10,10,LAMBDA(x,y,RAND())))", 1, 1, capabilities))
    .toEqual([[{ kind: "number", value: 50 }]]);
  expect(calls).toBe(100);
  calls = 0;
  expect(() => calculate("MAKEARRAY(10,10,LAMBDA(x,y,RAND()))", 1, 1,
    { ...capabilities, limits: { ...context.limits, workbookWork: 200 } })).toThrow("work limit exceeded");
  expect(calls).toBeGreaterThan(0);
  expect(calls).toBeLessThan(100);
});

it("exports the Excel future-function spelling", () => {
  const parsed = parseExpression("MAKEARRAY(2,3,LAMBDA(x,y,x*y))", { position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(serializeExpression(parsed.document, excelGrammar, false, true))
    .toBe("=_xlfn.MAKEARRAY(2,3,_xlfn.LAMBDA(x,y,x*y))");
});

it("uses referenced dimensions and callback values in ordinary scalar formulas", () => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 2 } },
    { row: 0, column: 1, value: { kind: "number", value: 3 } },
    { row: 0, column: 2, value: { kind: "blank" }, formula: "=SUM(MAKEARRAY(A1,B1,LAMBDA(x,y,x*y+A1)))" }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[2]!.value).toEqual({ kind: "number", value: 30 });
});
