import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000 }
};

function calculate(expression: string, rows = 1, columns = 1) {
  const parsed = parseExpression(expression, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", size: { rows: 1048576, columns: 16384 }, cells: [], formulaGroups: [{
    id: "slice", kind: "array", expression: serializeExpression(parsed.document, gnumericGrammar, false),
    range: { startRow: 0, startColumn: 0, endRow: rows - 1, endColumn: columns - 1 }
  }] }] }, context, true);
  return Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) =>
    book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value));
}

it.each([
  ["DROP", "1", [[4, 5, 6], [7, 8, 9]]],
  ["DROP", "-1", [[1, 2, 3], [4, 5, 6]]],
  ["DROP", "1,1", [[5, 6], [8, 9]]],
  ["DROP", "-1,-1", [[1, 2], [4, 5]]],
  ["DROP", ",-2", [[1], [4], [7]]],
  ["DROP", "1,", [[4, 5, 6], [7, 8, 9]]],
  ["DROP", "1.9,-1.9", [[4, 5], [7, 8]]],
  ["DROP", '"-1.9",TRUE', [[2, 3], [5, 6]]],
  ["TAKE", "2", [[1, 2, 3], [4, 5, 6]]],
  ["TAKE", "-2", [[4, 5, 6], [7, 8, 9]]],
  ["TAKE", "2,-1", [[3], [6]]],
  ["TAKE", "-2,2", [[4, 5], [7, 8]]],
  ["TAKE", ",1", [[1], [4], [7]]],
  ["TAKE", "1,", [[1, 2, 3]]],
  ["TAKE", "-1.9,2.9", [[7, 8]]],
  ["TAKE", 'TRUE,"2"', [[1, 2]]],
  ["TAKE", "99,-99", [[1, 2, 3], [4, 5, 6], [7, 8, 9]]]
] as const)("%s selects the right dimensions and values with %s", (name, args, expected) => {
  const expression = `_xlfn.${name}({1,2,3;4,5,6;7,8,9},${args})`;
  expect(calculate(expression, expected.length, expected[0].length))
    .toEqual(expected.map(row => row.map(value => ({ kind: "number", value }))));
  expect(calculate(`ROWS(${expression})`)).toEqual([[{ kind: "number", value: expected.length }]]);
  expect(calculate(`COLUMNS(${expression})`)).toEqual([[{ kind: "number", value: expected[0].length }]]);
});

it.each(["DROP", "TAKE"])("%s preserves Excel's future-function spelling", name => {
  const expression = `_xlfn.${name}(A1:C3,-1,2)`;
  const parsed = parseExpression(expression, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(`=${expression}`);
});

it.each<[string, string]>([
  ["DROP({1,2;3,4},0)", "#CALC!"],
  ["DROP({1,2;3,4},1,0)", "#CALC!"],
  ["DROP({1,2;3,4},2)", "#CALC!"],
  ["DROP({1,2;3,4},-99)", "#CALC!"],
  ["DROP({1,2;3,4},1,-2)", "#CALC!"],
  ["TAKE({1,2;3,4},0)", "#CALC!"],
  ["TAKE({1,2;3,4},1,0)", "#CALC!"],
  ["TAKE({1,2;3,4},-0.9)", "#CALC!"],
  ["TAKE({1,2;3,4},FALSE)", "#CALC!"],
  ['DROP({1,2;3,4},"oops")', "#VALUE!"],
  ['TAKE({1,2;3,4},"TRUE")', "#VALUE!"],
  ["DROP({1,2;3,4},#N/A)", "#N/A"],
  ["TAKE({1,2;3,4},1,1/0)", "#DIV/0!"],
  ["TAKE(#REF!,1)", "#REF!"],
  ["DROP({1;2})", "#VALUE!"],
  ["TAKE({1;2},1,1,1)", "#VALUE!"]
])("%s returns %s", (expression, value) => {
  expect(calculate(expression)).toEqual([[{ kind: "error", value }]]);
});

it.each<[string, CellValue[][]]>([
  ['TAKE({TRUE,"text";#N/A,4},1)', [[{ kind: "boolean", value: true }, { kind: "string", value: "text" }]]],
  ['DROP({TRUE,"text";#N/A,4},1)', [[{ kind: "error", value: "#N/A" }, { kind: "number", value: 4 }]]],
  ['TAKE("text",-10)', [[{ kind: "string", value: "text" }]]],
  ['DROP({#N/A;2},1)', [[{ kind: "number", value: 2 }]]]
])("preserves selected types and ignores discarded errors: %s", (expression, expected) => {
  expect(calculate(expression, expected.length, expected[0]!.length)).toEqual(expected);
});

it("bounds result allocation but reads only selected cells", () => {
  for (const formula of ["TAKE(A1:B101,101)", "DROP(A1:B101,1)"]) {
    expect(() => calculate(formula)).toThrow("limit exceeded");
  }
  expect(calculate("TAKE(B1:B1048576,1)")).toEqual([[{ kind: "number", value: 0 }]]);
  expect(calculate("DROP(B1:B1048576,1048575)")).toEqual([[{ kind: "number", value: 0 }]]);
});
