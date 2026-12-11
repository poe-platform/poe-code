import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };
const names: Workbook["names"] = [
  { name: "Temperature", expression: "=LAMBDA(temp,(5/9)*(temp-32))" },
  { name: "factorial", expression: "=LAMBDA(n,IF(n=0,1,n*factorial(n-1)))" },
  { name: "offset", expression: "=10" },
  { name: "captured", expression: "=LET(offset,20,LAMBDA(x,x+offset))" },
  { name: "global", expression: "=LAMBDA(x,x+offset)" },
  { name: "alias", expression: "=Temperature" },
  { name: "cycle", expression: "=cycle" }
];

it.each([
  ["Temperature(32)+Temperature(212)+Temperature(-40)", 60],
  ["temperature(212)", 100],
  ["alias(212)", 100],
  ["LET(area,LAMBDA(x,y,x*y),area(6,7))", 42],
  ["LET(f,LAMBDA(x,x*2),f(3)+f(4))", 14],
  ["LET(x,10,f,LAMBDA(x,y,x+y),f(2,x))", 12],
  ["LET(x,10,f,LAMBDA(y,x+y),LET(x,100,f(2)))", 12],
  ["LET(x,10,f,LAMBDA(y,x+y),x,100,f(2))", 12],
  ["LET(make,LAMBDA(x,LAMBDA(y,x+y)),f,make(10),f(2)+f(3))", 25],
  ["LAMBDA(x,LAMBDA(y,x+y))(10)(2)", 12],
  ["LET(f,LAMBDA(x,x+1),LAMBDA(g,g(5))(f))", 6],
  ["LET(f,LAMBDA(x,x),SUM(f({1,2;3,4})))", 10],
  ["LET(Temperature,LAMBDA(x,x+1),Temperature(5))", 6],
  ["LET(SUM,LAMBDA(x,x+1),SUM(5))", 6],
  ["LET(offset,100,global(2))", 12],
  ["captured(2)", 22],
  ["factorial(5)", 120],
  ["LET(f,LAMBDA(x,x),f())", "#VALUE!"],
  ["LET(f,LAMBDA(x,x),f(1,2))", "#VALUE!"],
  ["LET(Temperature,1,Temperature(5))", "#VALUE!"],
  ["Temperature()", "#VALUE!"],
  ["cycle(1)", "#NAME?"],
  ["unknown(1)", "#NAME?"]
])("evaluates reusable %s", (formula, value) => {
  const result = recalculateWorkbook({ names, sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it("prefers sheet-local function names and keeps named function bodies in their declaration scope", () => {
  const result = recalculateWorkbook({ names: [...names,
    { name: "Temperature", sheet: "s", expression: "=LAMBDA(x,x+1)" },
    { name: "offset", sheet: "s", expression: "=100" },
    { name: "wrapper", expression: "=LAMBDA(x,Temperature(x))" }
  ], sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: "=Temperature(5)+global(2)+wrapper(212)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 118 });
});

it.each([
  [{ formulaDependencyDepth: 40 }, "dependency depth limit"],
  [{ workbookWork: 500 }, "work limit"]
])("bounds recursive calls with %j", (limits, message) => {
  expect(() => recalculateWorkbook({ names: [{ name: "forever", expression: "=LAMBDA(x,forever(x))" }],
    sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: "=forever(1)", value: { kind: "blank" } }
    ] }] }, { ...context, limits: { ...context.limits, ...limits } }, true)).toThrow(message);
});

it("tracks references in reusable function bodies for subsequent input changes", () => {
  const input: Workbook = { names: [{ name: "add", expression: "=LAMBDA(x,x+$A$1)" }], sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 10 } },
    { row: 0, column: 1, formula: "=add(2)", value: { kind: "blank" } }
  ] }] };
  const calculated = recalculateWorkbook(input, context, true);
  expect(calculated.sheets[0]!.cells[1]!.value).toEqual({ kind: "number", value: 12 });
  const changed: Workbook = { ...calculated, sheets: [{ ...calculated.sheets[0]!, cells: [
    { row: 0, column: 0, value: { kind: "number", value: 20 } }, calculated.sheets[0]!.cells[1]!
  ] }] };
  const result = recalculateWorkbook(changed, context, false, undefined, {
    changed: { sheet: "s", row: 0, column: 0 }, target: { sheet: "s", row: 0, column: 1 }
  });
  expect(result.sheets[0]!.cells[1]!.value).toEqual({ kind: "number", value: 22 });
});
