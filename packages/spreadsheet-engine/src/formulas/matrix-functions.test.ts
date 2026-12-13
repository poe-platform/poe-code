import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

describe("matrix-functions", () => {
  const context: CapabilityContext = { signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }, own() {} };
  it.each<[string, number]>([
    ['=MDETERM({2,1;1,2})',3], ['=INDEX(MMULT({2,1;1,2},{1;3}),2,1)',7],
    ['=INDEX(MINVERSE({2,0;0,4}),2,2)',.25], ['=INDEX(MUNIT(3),2,2)',1],
    ['=INDEX(LINSOLVE({2,1;1,2},{4;5}),1,1)',1], ['=INDEX(CHOLESKY({4,2;2,2}),2,1)',1],
    ['=INDEX(EIGEN({2,0;0,1}),1,1)',2], ['=INDEX(MPSEUDOINVERSE({2,0;0,0}),1,1)',.5]
  ])("evaluates original matrix %s",(formula,value)=> {
    const result = recalculateWorkbook({sheets:[{id:'s',name:'Sheet',cells:[{row:0,column:0,formula,formulaDirty:true,value:{kind:'number',value:0}}]}]},context);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({kind:'number',value});
  });
});

describe("munit", () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([-1, -0.2, 0, 0.2, 0.999])("returns VALUE for MUNIT(%s) and updates dependent formulas", dimension => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "number", value: dimension } },
      { row: 0, column: 1, formula: "=MUNIT(A1)", value: { kind: "number", value: 99 } },
      { row: 0, column: 2, formula: "=ERROR.TYPE(B1)", value: { kind: "number", value: 99 } },
      { row: 0, column: 3, formula: '=IFERROR(B1,"invalid dimension")', value: { kind: "number", value: 99 } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "number", value: dimension }, { kind: "error", value: "#VALUE!" },
      { kind: "number", value: 3 }, { kind: "string", value: "invalid dimension" }
    ]);
  });

  it.each([
    ["MUNIT(1)", "number", 1], ["MUNIT(1.7)", "number", 1],
    ["SUM(MUNIT(2.9))", "number", 2],
    ["ROWS(MUNIT(2.9))", "number", 2], ["COLUMNS(MUNIT(2.9))", "number", 2],
    ["INDEX(MUNIT(2.9),2,2)", "number", 1], ["INDEX(MUNIT(2.9),1,2)", "number", 0],
    ["MUNIT(5001)", "error", "#NUM!"], ["MUNIT(1/0)", "error", "#DIV/0!"],
    ['MUNIT("invalid")', "error", "#VALUE!"]
  ] as const)("preserves dimension truncation, matrix values and other errors for %s", (formula, kind, value) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
  });
});
