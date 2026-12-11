import { expect, it } from "vitest";
import type { Cell, CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000, workbookWork: 2000 }
};
const cells: Cell[] = [
  { row: 1, column: 1, value: { kind: "number", value: 1 } },
  { row: 3, column: 3, value: { kind: "number", value: 2 } }
];
function calculate(expression: string, rows = 1, columns = 1, input = cells) {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", size: { rows: 1048576, columns: 16384 }, cells: input,
    formulaGroups: [{ id: "trim", kind: "array", expression: `=${expression}`,
      range: { startRow: 0, startColumn: 6, endRow: rows - 1, endColumn: 6 + columns - 1 } }] }] }, context, true);
  return Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) =>
    book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column + 6)!.value));
}
const numbers = (rows: number[][]) => rows.map(row => row.map(value => ({ kind: "number", value })));
it("trims the reduced range and materializes only interior blanks as zero", () => {
  expect(calculate("TRIMRANGE(A1:E5)", 3, 3)).toEqual(numbers([[1, 0, 0], [0, 0, 0], [0, 0, 2]]));
  expect(calculate("SUM(TRIMRANGE(A1:E5))")).toEqual(numbers([[3]]));
});
// https://support.microsoft.com/en-us/office/trimrange-function-d7812248-3bc5-4c6b-901c-1afa9564f999
for (const rows of [0, 1, 2, 3]) for (const columns of [0, 1, 2, 3]) {
  it(`supports documented row/column trim modes ${rows}/${columns}`, () => {
    const height = rows === 0 ? 5 : rows === 3 ? 3 : 4;
    const width = columns === 0 ? 5 : columns === 3 ? 3 : 4;
    expect(calculate(`ROWS(TRIMRANGE(A1:E5,${rows},${columns}))`)).toEqual(numbers([[height]]));
    expect(calculate(`COLUMNS(TRIMRANGE(A1:E5,${rows},${columns}))`)).toEqual(numbers([[width]]));
    const expected = Array.from({ length: height }, () => Array<number>(width).fill(0));
    const top = rows & 1 ? 1 : 0, left = columns & 1 ? 1 : 0;
    expected[1 - top]![1 - left] = 1; expected[3 - top]![3 - left] = 2;
    expect(calculate(`TRIMRANGE(A1:E5,${rows},${columns})`, height, width)).toEqual(numbers(expected));
  });
}
it("handles omitted options and sparse full-column and full-row inputs within the work budget", () => {
  expect(calculate("TRIMRANGE(B:B)")).toEqual(numbers([[1]]));
  expect(calculate("TRIMRANGE(4:4)")).toEqual(numbers([[2]]));
  expect(calculate("ROWS(TRIMRANGE(A1:E5,,0))")).toEqual(numbers([[3]]));
  expect(calculate("COLUMNS(TRIMRANGE(A1:E5,0,))")).toEqual(numbers([[3]]));
});
it.each(["-1", "4", '"bad"'])("rejects invalid trim options %s on either axis", option => {
  for (const args of [`${option},3`, `3,${option}`])
    expect(calculate(`TRIMRANGE(A1:E5,${args})`)).toEqual([[{ kind: "error", value: "#VALUE!" }]]);
});
it("preserves nonblank types, including zero, false, empty strings and errors", () => {
  const values: CellValue[] = [{ kind: "number", value: 0 }, { kind: "boolean", value: false }, { kind: "string", value: "" }, { kind: "error", value: "#N/A" }];
  expect(calculate("TRIMRANGE(A1:E5)", 1, 4, values.map((value, column) => ({ row: 2, column, value })))).toEqual([values]);
  expect(calculate('TRIMRANGE({0,FALSE,"",#N/A})', 1, 4)).toEqual([values]);
});
it("bounds output allocation and propagates errors", () => {
  expect(() => calculate("TRIMRANGE(B:B,0)")).toThrow("array limit exceeded");
  expect(calculate("TRIMRANGE(A1:E5,1/0)")).toEqual([[{ kind: "error", value: "#DIV/0!" }]]);
  expect(calculate("TRIMRANGE(A10:E20)")).toEqual([[{ kind: "error", value: "#CALC!" }]]);
});
