import { expect, it, vi } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };

function calculate(formula: string, ctx = context) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: "=" + formula, value: { kind: "blank" } }
  ] }] }, ctx, true).sheets[0]!.cells[0]!.value;
}

it.each([
  ["SUM(MAP({1,2;3,4},{10,20;30,40},LAMBDA(x,y,x*y)))", "number", 300],
  ["INDEX(MAP({1,2;3,4},{10,20;30,40},LAMBDA(x,y,x*y)),2,2)", "number", 160],
  ["ROWS(MAP({1,2;3,4},LAMBDA(x,x+1)))", "number", 2],
  ["COLUMNS(MAP({1,2;3,4},LAMBDA(x,x+1)))", "number", 2],
  ["SUM(MAP({1,2;3,4}+1,LAMBDA(x,x*2)))", "number", 28],
  ["MAP(3,LAMBDA(x,x+1))", "number", 4],
  ["LET(x,10,SUM(MAP({1,2},LAMBDA(x,x+1)))+x)", "number", 15],
  ["LET(y,10,SUM(MAP({1,2},(LAMBDA(x,x+y)))))", "number", 23],
  ["SUM(MAP({1,2},LAMBDA(x,SUM(MAP({3,4},LAMBDA(y,x*y))))))", "number", 21],
  ["SUM(MAP({1,2},LAMBDA(x,LAMBDA(y,x+y)(10))))", "number", 23],
  ["MAP(1,LAMBDA(x,X+1))+x", "error", "#NAME?"],
  ["MAP(1/0,LAMBDA(x,x+1))", "error", "#DIV/0!"],
  ["MAP(1/0,LAMBDA(x,7))", "error", "#DIV/0!"],
  ["MAP(1,LAMBDA(x,B1))", "number", 0],
  ["MAP(B1,LAMBDA(x,x))", "number", 0],
  ["MAP(1,LAMBDA(x,1/0))", "error", "#DIV/0!"],
  ["MAP(1,LAMBDA(x,{1,2}))", "error", "#CALC!"],
  ["MAP(1,LAMBDA(x,B1:C1))", "error", "#CALC!"]
] as const)("evaluates %s", (formula, kind, value) => expect(calculate(formula)).toEqual({ kind, value }));

it.each([
  "MAP()", "MAP(1)", "MAP(1,2)", "MAP(1,LAMBDA())", "MAP(1,LAMBDA(42))",
  "MAP(1,LAMBDA(x,y,x+y))", "MAP(1,2,LAMBDA(x,x))", "MAP(1,LAMBDA(1,2))",
  "MAP(1,2,LAMBDA(x,X,x))", "MAP(1,LAMBDA(Sheet1!x,x))",
  "MAP({1,2},{3;4},LAMBDA(x,y,x+y))", "MAP({1,2},3,LAMBDA(x,y,x+y))",
  "MAP({1,2;3,4},{10,20},LAMBDA(x,y,x+y))"
])("rejects incompatible inputs or callbacks in %s", formula => {
  expect(calculate(formula)).toEqual({ kind: "error", value: "#VALUE!" });
});

it("retains every cell's type and position, including errors and error recovery", () => {
  const input = '{TRUE,"text";#DIV/0!,4}';
  const expected = [
    [{ kind: "boolean", value: true }, { kind: "string", value: "text" }],
    [{ kind: "error", value: "#DIV/0!" }, { kind: "number", value: 4 }]
  ];
  for (let row = 0; row < 2; row++) for (let column = 0; column < 2; column++) {
    expect(calculate(`INDEX(MAP(${input},LAMBDA(x,x)),${row + 1},${column + 1})`)).toEqual(expected[row]![column]);
  }
  expect(calculate(`INDEX(MAP(${input},LAMBDA(x,IFERROR(x,"recovered"))),2,1)`))
    .toEqual({ kind: "string", value: "recovered" });
  expect(calculate("INDEX(MAP({1,0;2,4},LAMBDA(x,1/x)),1,2)"))
    .toEqual({ kind: "error", value: "#DIV/0!" });
  expect(calculate("INDEX(MAP({1,0;2,4},LAMBDA(x,1/x)),2,2)"))
    .toEqual({ kind: "number", value: 0.25 });
});

it("evaluates input arrays once and invokes the callback once per element", () => {
  const next = vi.fn(() => 0.5);
  expect(calculate("SUM(MAP({1,2;3,4}+RAND(),LAMBDA(x,x+RAND())))", { ...context, random: { next } }))
    .toEqual({ kind: "number", value: 14 });
  expect(next).toHaveBeenCalledTimes(5);
});

it("enforces the LAMBDA parameter limit", () => {
  const parameters = Array.from({ length: 253 }, (_, index) => `parameter_${index}`);
  const inputs = parameters.map(() => "1");
  expect(calculate(`MAP(${inputs.join(",")},LAMBDA(${parameters.join(",")},parameter_252))`))
    .toEqual({ kind: "number", value: 1 });
  expect(calculate(`MAP(${inputs.join(",")},1,LAMBDA(${parameters.join(",")},extra,extra))`))
    .toEqual({ kind: "error", value: "#VALUE!" });
});

it("honors cancellation between callback evaluations", () => {
  const controller = new AbortController();
  const next = vi.fn(() => { controller.abort(new Error("cancel MAP")); return 0.5; });
  expect(() => calculate("SUM(MAP({1,2;3,4},LAMBDA(x,RAND())))", {
    ...context, signal: controller.signal, random: { next }
  })).toThrow("cancel MAP");
  expect(next).toHaveBeenCalledTimes(1);
});

it("charges callback evaluation to work limits and admits array dimensions before callbacks", () => {
  const next = vi.fn(() => 0.5);
  expect(() => calculate("SUM(MAP(B1:C2,LAMBDA(x,RAND())))", {
    ...context, limits: { ...context.limits, cells: 3 }, random: { next }
  })).toThrow("range limit");
  expect(() => calculate("SUM(MAP({1,2;3,4},LAMBDA(x,RAND())))", {
    ...context, limits: { ...context.limits, cells: 3 }, random: { next }
  })).toThrow("array limit");
  expect(next).not.toHaveBeenCalled();
  expect(() => calculate("SUM(MAP(B1:B100,LAMBDA(x,RAND())))", {
    ...context, limits: { ...context.limits, workbookWork: 400 }, random: { next }
  })).toThrow("work limit");
  expect(next.mock.calls.length).toBeGreaterThan(0);
  expect(next.mock.calls.length).toBeLessThan(100);
});
