import { expect, it } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000 }
};

function calculate(formula: string, rows = 1, columns = 1) {
  const parsed = parseExpression(formula, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [], formulaGroups: [{
    id: "filter", kind: "array", expression: serializeExpression(parsed.document, gnumericGrammar, false),
    range: { startRow: 0, startColumn: 0, endRow: rows - 1, endColumn: columns - 1 }
  }] }] }, context, true);
  return Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) =>
    book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value));
}

it("parses and serializes the Excel FILTER identity", () => {
  const expression = "_xlfn._xlws.FILTER(B2:B4,C2:C4=1,0)";
  const parsed = parseExpression(expression, { grammar: excelGrammar, position: { sheet: "s", row: 1, column: 4 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(parsed.document.root).toMatchObject({ kind: "call", name: "EXCEL.FILTER" });
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(`=${expression}`);
});

it.each([
  ['{60;8000;25},{1;0;1}', [[60], [25]]],
  ['{60,8000,25},{TRUE,FALSE,TRUE}', [[60,25]]],
  ['{1,2;3,4;5,6},{1;0;-2}', [[1,2], [5,6]]],
  ['{1,2,3;4,5,6},{1,0,2}', [[1,3], [4,6]]]
])("filters rows and columns: %s", (args, expected) => {
  expect(calculate(`=_xlfn._xlws.FILTER(${args})`, expected.length, expected[0]!.length))
    .toEqual(expected.map(row => row.map(value => ({ kind: "number", value }))));
});

it.each<[string, CellValue]>([
  ['{1;2},{0;0},"empty"', { kind: "string", value: "empty" }],
  ['{1;2},{0;0},0', { kind: "number", value: 0 }],
  ['{1;2},{0;0},', { kind: "number", value: 0 }],
  ['{1;2},{0;0}', { kind: "error", value: "#CALC!" }],
  ['{1;2},{1;#DIV/0!},0', { kind: "error", value: "#DIV/0!" }],
  ['{1;2},{1;"invalid"},0', { kind: "error", value: "#VALUE!" }],
  ['{1;2},{1,0},0', { kind: "error", value: "#VALUE!" }],
  ['{1,2;3,4},{1,0;0,1},0', { kind: "error", value: "#VALUE!" }],
  ['{#N/A;2},{1;0},0', { kind: "error", value: "#N/A" }],
  ['{#N/A;2},{0;1},0', { kind: "number", value: 2 }],
  ['{1;2},{1;0},1/0', { kind: "number", value: 1 }],
  ['{1;2},{0;0},1/0', { kind: "error", value: "#DIV/0!" }],
  ['#REF!,TRUE,0', { kind: "error", value: "#REF!" }],
  ['{1;2},#N/A,0', { kind: "error", value: "#N/A" }],
  ['{TRUE;FALSE},{1;0}', { kind: "boolean", value: true }],
  ['{"east";"west"},{0;1}', { kind: "string", value: "west" }]
])("handles empty results, input errors and types: %s", (args, expected) => {
  expect(calculate(`=_xlfn._xlws.FILTER(${args})`)).toEqual([[expected]]);
});

it("returns an array fallback and permits FILTER inside a scalar SUM", () => {
  expect(calculate('=_xlfn._xlws.FILTER({1;2},{0;0},{7;8})', 2))
    .toEqual([[{ kind: "number", value: 7 }], [{ kind: "number", value: 8 }]]);
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 60 } },
    { row: 1, column: 0, value: { kind: "number", value: 8000 } },
    { row: 2, column: 0, value: { kind: "number", value: 25 } },
    { row: 0, column: 2, value: { kind: "number", value: 0 }, formula: "=SUM(EXCEL.FILTER(A1:A3,A1:A3<100,0))" }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[3]!.value).toEqual({ kind: "number", value: 85 });
});

it("bounds FILTER input traversal", () => {
  expect(() => recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 2, value: { kind: "blank" }, formula: "=EXCEL.FILTER(A1:A101,B1:B101,0)" }
  ] }] }, context, true)).toThrow("limit exceeded");
});

it("materializes range fallbacks with their dimensions and cell types", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 10 } },
    { row: 1, column: 0, value: { kind: "number", value: 20 } },
    { row: 0, column: 1, value: { kind: "boolean", value: false } },
    { row: 1, column: 1, value: { kind: "boolean", value: true } }
  ], formulaGroups: [{ id: "fallback", kind: "array", expression: "=EXCEL.FILTER(A1:A2,{0;0},A1:B2)",
    range: { startRow: 0, endRow: 1, startColumn: 3, endColumn: 4 } }] }] };
  const result = recalculateWorkbook(book, context, true).sheets[0]!;
  for (const cell of book.sheets[0]!.cells) {
    expect(result.cells.find(value => value.row === cell.row && value.column === cell.column + 3)!.value).toEqual(cell.value);
  }
});

it("bounds fallback traversal only when the fallback is used", () => {
  const book = (mask: number): Workbook => ({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 2, value: { kind: "blank" }, formula: `=ISREF(EXCEL.FILTER({1},${mask},A1:A101))` }
  ] }] });
  expect(() => recalculateWorkbook(book(0), context, true)).toThrow("limit exceeded");
  expect(recalculateWorkbook(book(1), context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "boolean", value: false });
});

it("recalculates existing array members and their total after an input changes", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Payments", cells: [
    ...[60, 8000, 25].map((value, row) => ({ row: row + 1, column: 1, value: { kind: "number" as const, value } })),
    ...[1, 0, 1].map((value, row) => ({ row: row + 1, column: 2, value: { kind: "number" as const, value } })),
    { row: 1, column: 4, value: { kind: "number", value: 0 } },
    { row: 2, column: 4, value: { kind: "number", value: 0 } },
    { row: 1, column: 6, value: { kind: "number", value: 0 }, formula: "=SUM(E2:E3)" }
  ], formulaGroups: [{ id: "approved", kind: "array", expression: "=EXCEL.FILTER(B2:B4,C2:C4=1,0)",
    range: { startRow: 1, startColumn: 4, endRow: 2, endColumn: 4 } }] }] };
  for (const [amount, expected] of [[60, [60, 25, 85]], [90, [90, 25, 115]]] as const) {
    const changed = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: amount } } : cell) })) };
    const result = recalculateWorkbook(changed, context, true);
    expect(result.sheets[0]!.cells.filter(cell => cell.column >= 4).map(cell => cell.value))
      .toEqual(expected.map(value => ({ kind: "number", value })));
    expect(result.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
    expect(result.sheets[0]!.cells.find(cell => cell.column === 6)?.formula).toBe("=SUM(E2:E3)");
  }
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 60 });
});
