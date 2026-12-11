import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000, workbookWork: 10000 }
};

function calculate(formula: string, ctx = context) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: `=${formula}`, arrayStringLiterals: true, value: { kind: "blank" } }
  ] }] }, ctx, true).sheets[0]!.cells[0]!.value;
}

it.each([
  ["INDEX(SCAN(0,{1,2;3,4},LAMBDA(x,y,x+y)),1,1)", 1],
  ["INDEX(SCAN(0,{1,2;3,4},LAMBDA(x,y,x+y)),1,2)", 3],
  ["INDEX(SCAN(0,{1,2;3,4},LAMBDA(x,y,x+y)),2,1)", 6],
  ["INDEX(SCAN(0,{1,2;3,4},LAMBDA(x,y,x+y)),2,2)", 10],
  ["ROWS(SCAN(0,{1,2;3,4},LAMBDA(x,y,x+y)))", 2],
  ["COLUMNS(SCAN(0,{1,2;3,4},LAMBDA(x,y,x+y)))", 2],
  ["SUM(SCAN(10,{1,2;3,4},LAMBDA(x,y,x+y)))", 60],
  ["INDEX(SCAN(0,{1,2;3,4},LAMBDA(x,y,x*10+y)),2,2)", 1234],
  ["INDEX(SCAN(,{1,2},LAMBDA(x,y,x+y+1)),1,2)", 5],
  ["INDEX(SCAN({1,2},LAMBDA(x,y,x+y+1)),1,2)", 5],
  ["SCAN(10,2,LAMBDA(x,y,x+y))", 12],
  ["SCAN(0,{1},LAMBDA(x,y,{7}))", 7],
  ["LET(offset,5,SUM(SCAN(0,{1,2},LAMBDA(x,y,x+y+offset))))", 19],
  ["SUM(SCAN(0,{1,2},(LAMBDA(x,y,x+y))))", 4],
  ["SUM(SCAN(0,{1,2},LAMBDA(x,y,SUM(SCAN(x,{1,2},LAMBDA(x,z,x+z))))))", 16],
  ["SUM(SCAN(0,B1:B3,LAMBDA(x,y,x+1)))", 6],
  ["INDEX(SCAN(0,{1,0,2},LAMBDA(x,y,IFERROR(x,0)+1/y)),1,3)", .5]
])("preserves each accumulator and the input shape in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it.each([
  ['INDEX(SCAN("",{"a","b","c"},LAMBDA(x,y,x&y)),1,3)', { kind: "string", value: "abc" }],
  ['INDEX(SCAN("prefix",{"a";"b"},LAMBDA(x,y,x&y)),2,1)', { kind: "string", value: "prefixab" }],
  ['INDEX(SCAN(FALSE,{TRUE,FALSE},LAMBDA(x,y,y)),1,1)', { kind: "boolean", value: true }],
  ["INDEX(SCAN(0,{1,0,2},LAMBDA(x,y,x+1/y)),1,1)", { kind: "number", value: 1 }],
  ["INDEX(SCAN(0,{1,0,2},LAMBDA(x,y,x+1/y)),1,3)", { kind: "error", value: "#DIV/0!" }],
  ["INDEX(SCAN(0,{1,#N/A,2},LAMBDA(x,y,y)),1,2)", { kind: "error", value: "#N/A" }]
])("preserves typed results and element errors in %s", (formula, expected) => expect(calculate(formula)).toEqual(expected));

it.each([
  ["SCAN()", "#VALUE!"], ["SCAN({1,2})", "#VALUE!"],
  ["SCAN(0,{1},LAMBDA(x,y,x+y),4)", "#VALUE!"],
  ["SCAN(0,{1},LAMBDA(x,x))", "#VALUE!"],
  ["SCAN(0,{1},LAMBDA(x,y,z,x+y+z))", "#VALUE!"],
  ["SCAN(0,{1},LAMBDA(x,X,x))", "#VALUE!"],
  ["SCAN(0,{1},LAMBDA(1,y,y))", "#VALUE!"],
  ["SCAN(0,{1},42)", "#VALUE!"],
  ["SCAN(0,{1},1/0)", "#DIV/0!"],
  ["SCAN(0,1/0,LAMBDA(x,y,x+y))", "#DIV/0!"],
  ["SCAN(1/0,{1},LAMBDA(x,y,x+y))", "#DIV/0!"],
  ["SCAN(0,{1},LAMBDA(x,y,{1,2}))", "#CALC!"],
  ["SCAN(0,{1},LAMBDA(x,y,B1:B2))", "#CALC!"]
])("validates callback arity and errors in %s", (formula, value) => expect(calculate(formula)).toEqual({ kind: "error", value }));

it("bounds range allocation, callback work and retained accumulator text", () => {
  expect(() => calculate("SUM(SCAN(0,B:B,LAMBDA(x,y,x+1)))")).toThrow("range limit");
  expect(() => calculate("SUM(SCAN(0,B1:B100,LAMBDA(x,y,x+1)))", {
    ...context, limits: { ...context.limits, workbookWork: 150 }
  })).toThrow("work limit");
  expect(() => calculate('SCAN("",B1:B100,LAMBDA(x,y,x&"abcdef"))', {
    ...context, limits: { ...context.limits, outputBytes: 200 }
  })).toThrow("text limit");
  // Five UTF-8 prefixes occupy 60 bytes, though their UTF-16 lengths total 30.
  expect(() => calculate('SCAN("",{1,2,3,4,5},LAMBDA(x,y,x&"😀"))', {
    ...context, limits: { ...context.limits, outputBytes: 59 }
  })).toThrow("text limit");
});
