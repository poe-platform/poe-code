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

it.each([
  ['COUNTIF(A2:A6,"<>OK")', 3],
  ['COUNTIFS(A2:A6,"<>OK")', 3],
  ['COUNTIF(A2:A6,"OK")', 2],
  ['COUNTIFS(A2:A6,"OK")', 2],
  ['COUNTIF(A3,"<>OK")', 1],
  ['COUNTIFS(A3,"<>OK")', 1],
  ['COUNTIF(A6,"<>OK")', 1],
  ['COUNTIFS(A6,"<>OK")', 1],
  ['COUNTIF(A2:A6,"<>")', 5],
  ['COUNTIFS(A2:A6,"<>")', 5],
  ['COUNTIFS(A2:A6,"<>OK",B2:B6,">1")', 2],
  ['COUNTIFS(B2:B6,">1",A2:A6,"<>OK")', 2],
  ['COUNTIFS(A2:A6,"<>OK",B2:B6,"=1")', 1],
  ['COUNTIFS(A2:A6,"<>OK",B2:B6,">3")', 0],
  ['COUNTIFS(A2:A6,"OK",B2:B6,">1")', 1],
  ['SUMIF(A2:A6,"<>OK")', "#N/A"],
  ['AVERAGEIF(A2:A6,"<>OK")', "#N/A"],
  ['SUMIFS(A2:A6,B2:B6,">1")', "#DIV/0!"],
  ['AVERAGEIFS(A2:A6,B2:B6,">1")', "#DIV/0!"],
  ['SUMIF(A2:A6,"<>OK",B2:B6)', 6],
  ['AVERAGEIF(A2:A6,"<>OK",B2:B6)', 2],
  ['SUMIFS(B2:B6,A2:A6,"<>OK")', 6],
  ['AVERAGEIFS(B2:B6,A2:A6,"<>OK")', 2],
  ['COUNTIF(#REF!,"<>OK")', "#REF!"],
  ['COUNTIFS(#REF!,"<>OK")', "#REF!"],
  ['COUNTIFS(A2:A6,"<>OK",B2:B5,">1")', "#VALUE!"],
  ['COUNTIFS(A2:A6,"<>OK",B2:B6)', "#VALUE!"]
] as const)("evaluates %s when matching statuses include errors", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Statuses", cells: [
    { row: 1, column: 0, value: { kind: "string", value: "OK" } },
    { row: 2, column: 0, value: { kind: "error", value: "#N/A" } },
    { row: 3, column: 0, value: { kind: "string", value: "Pending" } },
    { row: 4, column: 0, value: { kind: "string", value: "OK" } },
    { row: 5, column: 0, value: { kind: "error", value: "#DIV/0!" } },
    { row: 1, column: 1, value: { kind: "number", value: 1 } },
    { row: 2, column: 1, value: { kind: "number", value: 1 } },
    { row: 3, column: 1, value: { kind: "number", value: 2 } },
    { row: 4, column: 1, value: { kind: "number", value: 2 } },
    { row: 5, column: 1, value: { kind: "number", value: 3 } },
    { row: 1, column: 4, value: { kind: "blank" }, formula: `=${formula}` }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 4)?.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});
