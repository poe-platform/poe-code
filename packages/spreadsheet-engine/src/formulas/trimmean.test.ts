import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  [0, 2971], [0.5799, 325], [0.5799999999999998, 325],
  [0.58, 100], [0.5800000000000001, 100], [0.5801, 100], [0.59, 100],
  [0.9999999999999999, 100]
] as const)("trims repair costs at percentage %s", (percent, expected) => {
  const repairs = Array.from({ length: 100 }, (_, i) => i < 71 ? 100 : 10000);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Report", cells: [
    { row: 0, column: 0, formula: `=TRIMMEAN({${repairs.join(";")}},${percent})`, value: { kind: "blank" } },
    { row: 1, column: 0, formula: "=A1*100", value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 1, operations: 100000 }
  }, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "number", value: expected }, { kind: "number", value: expected * 100 }
  ]);
});
