import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["SUBTOTAL(109,A1:A4)", "AGGREGATE(9,5,A1:A4)"])("%s skips every row in a hidden metadata span", expression => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", rows: [{ index: 1, repetitions: 2, hidden: true }],
    cells: [...[10, 20, 30, 40].map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
      { row: 0, column: 1, value: { kind: "blank" }, formula: "=" + expression }] }] }, {
    own() {}, signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 1)?.value).toEqual({ kind: "number", value: 50 });
});
