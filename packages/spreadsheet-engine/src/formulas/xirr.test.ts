import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  { name: "annual flows with a later first timestamp", values: [-1000000, 1100000], dates: [45658.75, 46023.25], expected: .1 },
  { name: "annual flows with an earlier first timestamp", values: [-1000000, 1100000], dates: [45658.25, 46023.75], expected: .1 },
  { name: "a timestamp before the first on the same day", values: [-100, -100, 220], dates: [45658.75, 45658.25, 46023.5], expected: .1 },
  { name: "valid unsorted dates", values: [-100, 121, 0], dates: [45658.75, 46388.25, 46023.5], expected: .1 },
  { name: "Excel-cached irregular flows", values: [-20, 9, 9, 9, 9, 9], dates: [23, 23.67, 123.69, 400.992, 500, 500], expected: 3.131423544883728 },
])("uses calendar days for $name", ({ values, dates, expected }) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    ...values.map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
    ...dates.map((value, row) => ({ row, column: 1, value: { kind: "number" as const, value } })),
    ...dates.map((value, row) => ({ row, column: 2, value: { kind: "number" as const, value: Math.trunc(value) } })),
    { row: 0, column: 3, formula: `=XIRR(A1:A${values.length},B1:B${values.length})`, value: { kind: "blank" } },
    { row: 0, column: 4, formula: `=XIRR(A1:A${values.length},C1:C${values.length})`, value: { kind: "blank" } },
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 },
  }, true);
  const cells = book.sheets[0]!.cells;
  const fractional = cells.find(cell => cell.column === 3)!.value;
  const integer = cells.find(cell => cell.column === 4)!.value;
  expect(integer).toEqual({ kind: "number", value: expect.closeTo(expected, 8) });
  expect(fractional).toEqual(integer);
});
