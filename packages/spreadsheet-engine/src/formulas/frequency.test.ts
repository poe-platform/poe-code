import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  { bins: [10, 20, 15, 5], counts: [5, 1, 2, 3, 4] },
  { bins: [5, 10, 15, 20], counts: [3, 5, 2, 1, 4] },
  { bins: [20, 15, 10, 5], counts: [1, 2, 5, 3, 4] },
  { bins: [10, 5, 10, 20], counts: [5, 3, 0, 3, 4] },
  { bins: [], counts: [15] }
])("keeps frequency counts aligned with thresholds $bins and overflow last", ({ bins, counts }) => {
  const data = [1, 7, 23, 12, 13, 90, 8, 78, 24, 16, 3, 4, 9, 7.7, 8.5];
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    ...data.map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
    ...bins.map((value, row) => ({ row, column: 1, value: { kind: "number" as const, value } })),
    ...counts.map((_, row) => ({ row, column: 2, value: { kind: "blank" as const },
      formula: `=INDEX(FREQUENCY(A1:A15,B1:B${Math.max(1, bins.length)}),${row + 1},1)` }))
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value))
    .toEqual(counts.map(value => ({ kind: "number", value })));
});
