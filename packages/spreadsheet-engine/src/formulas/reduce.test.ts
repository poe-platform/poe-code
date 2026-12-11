import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };

it.each([
  ["REDUCE(0,{1,2,3;4,5,6},LAMBDA(x,y,x+y))", "number", 21],
  ["REDUCE(10,{1,2,3},LAMBDA(x,y,x+y))", "number", 16],
  ["REDUCE(0,{1,2;3,4},LAMBDA(x,y,x*10+y))", "number", 1234],
  ['REDUCE("",{"a","b";"c","d"},LAMBDA(x,y,x&y))', "string", "abcd"],
  ["REDUCE(, {1,2,3},LAMBDA(x,y,x+y))", "number", 6],
  ["REDUCE(10,2,LAMBDA(x,y,x+y))", "number", 12],
  ["REDUCE(TRUE,{1,2},LAMBDA(x,y,AND(x,y>0)))", "boolean", true],
  ["LET(y,10,REDUCE(y,{1,2},LAMBDA(x,y,x+y))+y)", "number", 23],
  ["LET(z,10,REDUCE(0,{1,2},LAMBDA(x,y,x+y+z)))", "number", 23],
  ["REDUCE(0,{1,2},(LAMBDA(x,y,X+Y)))", "number", 3],
  ["REDUCE(0,{1,2},LAMBDA(x,y,REDUCE(x,{3,4},LAMBDA(a,b,a+b))+y))", "number", 17],
  ["_xlfn.REDUCE(0,{1,2},_xlfn.LAMBDA(_xlpm.x,_xlpm.y,_xlpm.x+_xlpm.y))", "number", 3],
  ["REDUCE(0,{1,2},LAMBDA(x,y,x+y))+x", "error", "#NAME?"],
  ["REDUCE(0,{1,0},LAMBDA(x,y,x+1/y))", "error", "#DIV/0!"],
  ["REDUCE(0,{1,0,2},LAMBDA(x,y,IFERROR(x,0)+1/y))", "number", 0.5],
  ["REDUCE(1/0,{1,2},LAMBDA(x,y,IFERROR(x,0)+y))", "number", 3],
  ["REDUCE(0,{1,#N/A,2},LAMBDA(x,y,x+IFERROR(y,0)))", "number", 3],
  ["REDUCE(0,{1,#N/A,2},LAMBDA(x,y,x+y))", "error", "#N/A"],
  ["REDUCE(0,{1,2},LAMBDA(x,x))", "error", "#VALUE!"],
  ["REDUCE(0,{1,2},LAMBDA(x,y,z,x+y))", "error", "#VALUE!"],
  ["REDUCE(0,{1,2},LAMBDA(x,X,x))", "error", "#VALUE!"],
  ["REDUCE(0,{1,2},LAMBDA(1,y,y))", "error", "#VALUE!"],
  ["REDUCE(0,{1,2},42)", "error", "#VALUE!"],
  ["REDUCE(0,{1,2},1/0)", "error", "#DIV/0!"],
  ["REDUCE(0,{1,2},missing)", "error", "#NAME?"],
  ["REDUCE(0,NA(),LAMBDA(x,y,99))", "error", "#N/A"],
  ["REDUCE()", "error", "#VALUE!"],
  ["REDUCE(0,{1,2})", "error", "#VALUE!"],
  ["REDUCE(0,{1,2},LAMBDA(x,y,x+y),9)", "error", "#VALUE!"],
  ["SUM(REDUCE({10,20},{1,2},LAMBDA(x,y,x+y)))", "number", 36]
])("evaluates %s", (formula, kind, value) => {
  const parsed = parseExpression(formula, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [{ row: 0, column: 0,
    formula: serializeExpression(parsed.document, gnumericGrammar, false), arrayStringLiterals: true, value: { kind: "blank" } }] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});

it("visits blank range positions in row-major order and recalculates changed inputs", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 1, column: 1, value: { kind: "number", value: 4 } },
    { row: 0, column: 0, value: { kind: "number", value: 1 } },
    { row: 1, column: 0, value: { kind: "number", value: 3 } },
    { row: 0, column: 3, formula: "=REDUCE(0,A1:B2,LAMBDA(x,y,x*10+y))", value: { kind: "blank" } }
  ] }] };
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 3)!.value).toEqual({ kind: "number", value: 1034 });
  const changed = { ...result, sheets: result.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 9 } } : cell) })) };
  expect(recalculateWorkbook(changed, context, true).sheets[0]!.cells.find(cell => cell.column === 3)!.value)
    .toEqual({ kind: "number", value: 1039 });
});

it.each(["=REDUCE(0,A1:A1000,LAMBDA(x,y,x+1))", "=REDUCE(0,{1;2;3},LAMBDA(x,y,REDUCE(0,A1:A1000,LAMBDA(a,b,a+1))))"])
("charges callback work to the shared calculation budget: %s", formula => {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [{ row: 0, column: 1, formula, value: { kind: "blank" } }] }] };
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 2000 } }, true))
    .toThrow("work limit exceeded");
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "blank" });
});
