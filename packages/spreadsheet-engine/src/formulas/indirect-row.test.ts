import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each(['ROW(INDIRECT(E9&":"&E10))', 'ROW(INDIRECT("8:10"))', 'ROW($A8:$A10)'])("retains the reference in array %s", formula => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Tests",
    formulaGroups: [{ id: "a", kind: "array", expression: formula,
      range: { startRow: 8, endRow: 10, startColumn: 1, endColumn: 1 } }],
    cells: [
      { row: 8, column: 4, value: { kind: "number", value: 8 } },
      { row: 9, column: 4, value: { kind: "number", value: 10 } },
      { row: 8, column: 1, formula, formulaGroup: "a", value: { kind: "blank" } }
    ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
    .toEqual([8, 9, 10].map(value => ({ kind: "number", value })));
});
