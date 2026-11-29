import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["COUNTIF(A1:A7,NA())", 2],
  ["COUNTIF(A1:A7,A2)", 2],
  ["COUNTIF(A1:A7,1/0)", 1],
  ["COUNTIF(A1:A7,#VALUE!)", 0],
  ["COUNTIF(A1:A7,500)", 1],
  ['COUNTIF(A1:A7,">0")', 2],
  ['COUNTIF(A1:A7,"pending")', 1],
  ["COUNTIF(#REF!,NA())", "#REF!"],
  ["SUMIF(A1:A7,NA())", "#N/A"],
  ["AVERAGEIF(A1:A7,NA())", "#N/A"]
] as const)("evaluates %s with mixed values and errors", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Invoices", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 500 } },
    { row: 1, column: 0, value: { kind: "blank" }, formula: "=NA()" },
    { row: 2, column: 0, value: { kind: "number", value: 125 } },
    { row: 3, column: 0, value: { kind: "blank" }, formula: "=1/0" },
    { row: 4, column: 0, value: { kind: "error", value: "#N/A" } },
    { row: 5, column: 0, value: { kind: "string", value: "#N/A" } },
    { row: 6, column: 0, value: { kind: "string", value: "pending" } },
    { row: 0, column: 1, value: { kind: "blank" }, formula: `=${formula}` }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 1)?.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});
