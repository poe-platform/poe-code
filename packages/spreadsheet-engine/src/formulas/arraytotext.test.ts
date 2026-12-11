import { expect, it } from "vitest";
import type { Cell, CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it("serializes mixed ranges as text, retains blanks and recalculates dependents after edits", () => {
  const inputs: Cell[] = [
    { row: 0, column: 3, value: { kind: "number", value: 12 } },
    { row: 0, column: 4, value: { kind: "number", value: 0.1 }, style: { numberFormat: "0.00%" } },
    { row: 1, column: 3, value: { kind: "number", value: 12.56 } },
    { row: 1, column: 4, value: { kind: "boolean", value: false } },
    { row: 2, column: 3, value: { kind: "number", value: -34.67 } },
    { row: 2, column: 4, value: { kind: "boolean", value: true } },
    { row: 3, column: 3, value: { kind: "blank" }, formula: "=1/0" }
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [...inputs,
    ...["=ARRAYTOTEXT(D1:E4)", "=ARRAYTOTEXT(D1:E4,0)", "=ARRAYTOTEXT(D1:E4,1)",
      "=ISTEXT(A1)", "=ISERROR(D4)", "=D1*2"].map((formula, row) => ({
      row, column: 0, formula, value: { kind: "blank" as const }
    }))
  ] }] };
  const before = structuredClone(book);
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 0).map(cell => cell.value)).toEqual([
    { kind: "string", value: "12, 0.1, 12.56, FALSE, -34.67, TRUE, #DIV/0!, " },
    { kind: "string", value: "12, 0.1, 12.56, FALSE, -34.67, TRUE, #DIV/0!, " },
    { kind: "string", value: "{12,0.1;12.56,FALSE;-34.67,TRUE;#DIV/0!,}" },
    { kind: "boolean", value: true }, { kind: "boolean", value: true },
    { kind: "number", value: 24 }
  ]);
  expect(book).toEqual(before);
  expect(result.sheets[0]!.cells.filter(cell => !cell.formula)).toEqual(inputs.filter(cell => !cell.formula));
  expect(result.sheets[0]!.cells.map(cell => cell.formula)).toEqual(book.sheets[0]!.cells.map(cell => cell.formula));
  const changed = { ...result, sheets: result.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 0 && cell.column === 3 ? { ...cell, value: { kind: "number" as const, value: 24 } } : cell) })) };
  const updated = recalculateWorkbook(changed, context, true).sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 0)!;
  expect(updated.value).toEqual({ kind: "string", value: "{24,0.1;12.56,FALSE;-34.67,TRUE;#DIV/0!,}" });
});

it.each<[string, CellValue]>([
  ['ARRAYTOTEXT({1,"a,b";TRUE,"a\\"b"},1)', { kind: "string", value: '{1,"a,b";TRUE,"a""b"}' }],
  ['ARRAYTOTEXT({1,"a,b";TRUE,"a\\"b"})', { kind: "string", value: '1, a,b, TRUE, a"b' }],
  ['ARRAYTOTEXT({"",#N/A},1)', { kind: "string", value: '{"",#N/A}' }],
  ['ARRAYTOTEXT(Z99,1)', { kind: "string", value: '{}' }],
  ['ARRAYTOTEXT(1/0,1)', { kind: "string", value: '{#DIV/0!}' }],
  ['ARRAYTOTEXT(7,1)', { kind: "string", value: '{7}' }],
  ['ARRAYTOTEXT(1/3,1)', { kind: "string", value: '{0.333333333333333}' }],
  ['ARRAYTOTEXT(0.1+0.2)', { kind: "string", value: '0.3' }],
  ['ARRAYTOTEXT(0.000000007123456)', { kind: "string", value: '0.000000007123456' }],
  ['ARRAYTOTEXT(7,)', { kind: "string", value: '7' }],
  ['ARRAYTOTEXT({1,2},2)', { kind: "error", value: '#VALUE!' }],
  ['ARRAYTOTEXT({1,2},-1)', { kind: "error", value: '#VALUE!' }],
  ['ARRAYTOTEXT({1,2},"invalid")', { kind: "error", value: '#VALUE!' }],
  ['ARRAYTOTEXT({1,2},1/0)', { kind: "error", value: '#DIV/0!' }],
  ['ARRAYTOTEXT()', { kind: "error", value: '#N/A' }],
  ['ARRAYTOTEXT(1,0,0)', { kind: "error", value: '#N/A' }]
])("evaluates %s with typed content and format errors", (formula, expected) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual(expected);
});
