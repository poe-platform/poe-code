import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["SINGLE(A1:A3)", 1, 3, 2],
  ["POWER(SINGLE(A1:A3),3)", 1, 3, 8],
  ["SINGLE(A1:C1)", 3, 1, 4],
  ["SINGLE(A1)", 3, 3, 1],
  ["SINGLE(42)", 1, 3, 42],
  ["SINGLE({7,8;9,10})", 1, 3, 7],
  ["SINGLE(A1:A3)", 3, 3, "#VALUE!"],
  ["SINGLE(A1:C1)", 3, 3, "#VALUE!"],
  ["SINGLE(A1:B2)", 1, 3, "#VALUE!"],
  ["SINGLE(1/0)", 1, 3, "#DIV/0!"],
  ["SINGLE()", 1, 3, "#N/A"],
  ["SINGLE(1,2)", 1, 3, "#N/A"],
] as const)("intersects %s at row %s column %s", (formula, row, column, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "sheet", name: "Sheet",
    formulaGroups: [{ id: "array", kind: "array", expression: `=${formula}`,
      range: { startRow: row, endRow: row, startColumn: column, endColumn: column } }],
    cells: [
      { row: 0, column: 0, value: { kind: "number", value: 1 } },
      { row: 1, column: 0, value: { kind: "number", value: 2 } },
      { row: 2, column: 0, value: { kind: "number", value: 3 } },
      { row: 0, column: 1, value: { kind: "number", value: 4 } },
      { row: 0, column: 2, value: { kind: "number", value: 5 } },
      { row, column, formula: `=${formula}`, formulaGroup: "array", value: { kind: "blank" } },
    ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 },
  }, true);
  expect(result.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value)
    .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});
