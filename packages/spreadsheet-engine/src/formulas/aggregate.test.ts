import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([400, 500])("AGGREGATE keeps approved invoices when a price is pending (%s)", amount => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Invoices", cells: [
    { row: 0, column: 0, value: { kind: "number", value: amount } },
    { row: 1, column: 0, value: { kind: "number", value: 250 } },
    { row: 2, column: 0, value: { kind: "blank" }, formula: "=NA()" },
    { row: 0, column: 1, value: { kind: "blank" }, formula: "=AGGREGATE(9,6,A1:A3)" },
    { row: 1, column: 1, value: { kind: "blank" }, formula: "=IFERROR(B1,0)" },
    { row: 2, column: 1, value: { kind: "blank" }, formula: "=A1+A2" },
    { row: 3, column: 1, value: { kind: "blank" }, formula: "=AGGREGATE(9,4,A1:A3)" }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells.filter(c => c.column === 1).map(c => c.value)).toEqual([
    ...Array.from({ length: 3 }, () => ({ kind: "number", value: amount + 250 })),
    { kind: "error", value: "#N/A" }
  ]);
});

it.each([[0, "#N/A"], [1, "#N/A"], [2, 650], [3, 400], [4, "#N/A"], [5, "#N/A"], [6, 1300], [7, 1050]] as const)("AGGREGATE option %s handles hidden rows, errors and nested totals", (option, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Invoices", rows: [{ index: 1, hidden: true }], cells: [
    { row: 0, column: 0, value: { kind: "number", value: 400 } },
    { row: 1, column: 0, value: { kind: "number", value: 250 } },
    { row: 2, column: 0, value: { kind: "error", value: "#N/A" } },
    { row: 3, column: 0, value: { kind: "blank" }, formula: "=SUBTOTAL(9,A1:A2)" },
    { row: 0, column: 1, value: { kind: "blank" }, formula: `=AGGREGATE(9,${option},A1:A4)` }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells.find(c => c.column === 1)?.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});
