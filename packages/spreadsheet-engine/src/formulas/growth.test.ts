import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["INDEX(GROWTH({100;200;300;600},{0,0;1,0;0,1;1,1},{2,1;1,1}),1,1)", 1200],
  ["INDEX(GROWTH({100;200;300;600},{0,0;1,0;0,1;1,1},{2,1;1,1}),2,1)", 600],
  ["INDEX(GROWTH({100,200,300,600},{0,1,0,1;0,0,1,1},{2,1;1,1}),1,2)", 600],
  ["INDEX(GROWTH({100;200;300;600},{0,0;1,0;0,1;1,1}),4,1)", 600],
  ["INDEX(GROWTH({100,200,300,600},{0,1,0,1;0,0,1,1}),1,4)", 600],
  ["GROWTH({1;2;3;6},{0,0;1,0;0,1;1,1},{2,1},FALSE)", 12],
  ["GROWTH({2;4;8},{1;2;3},{4})", 16],
  ["INDEX(GROWTH({2,4,8},{1,2,3},{4,5}),1,2)", 32],
  ["INDEX(GROWTH({2;4;8}),3,1)", 8],
  ["GROWTH({100;200;300;600},{0,0;1,0;0,1;1,1},{2})", "#NUM!"],
  ["GROWTH({100,200,300,600},{0,1,0,1;0,0,1,1},{2,1})", "#NUM!"],
  ["GROWTH({0;200;300;600},{0,0;1,0;0,1;1,1},{2,1})", "#NUM!"],
  ["GROWTH({-100;200;300;600},{0,0;1,0;0,1;1,1},{2,1})", "#NUM!"]
] as const)("evaluates %s", (expression, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${expression}`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  const value = book.sheets[0]!.cells[0]!.value;
  if (typeof expected === "number") {
    expect(value.kind).toBe("number");
    if (value.kind === "number") expect(value.value).toBeCloseTo(expected, 8);
  } else {
    expect(value).toEqual({ kind: "error", value: expected });
  }
});
