import { expect, it } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { dirtyWorkbook } from "../workbook/updates/recalculation.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000 }
};

function calculate(expression: string, rows = 1, columns = 1, grammar = excelGrammar) {
  const parsed = parseExpression(expression, { grammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{
    id: "if", kind: "array", expression: serializeExpression(parsed.document, gnumericGrammar, false),
    range: { startRow: 0, startColumn: 0, endRow: rows - 1, endColumn: columns - 1 }
  }] }] }, context, true);
  return Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) =>
    book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value));
}

const n = (value: number): CellValue => ({ kind: "number", value });
const na: CellValue = { kind: "error", value: "#N/A" };
const a: CellValue = { kind: "string", value: "A" };

it.each<[string, CellValue[][]]>([
  ["IF({TRUE;FALSE;TRUE},{1,2},{7,8})", [[n(1), n(2)], [n(7), n(8)], [n(1), n(2)]]],
  ["IF({TRUE,FALSE},{1,2,3,4},{10,11,12,13})", [[n(1), n(11), na, na]]],
  ['IF({TRUE,FALSE,TRUE},{1,2,3},{"A"})', [[n(1), a, n(3)]]],
  ["IF({TRUE;FALSE;TRUE},{1;2},{10;11})", [[n(1)], [n(11)], [na]]],
  ["IF({TRUE,FALSE,TRUE},{1,2},{10,11,12})", [[n(1), n(11), na]]],
  ["IF({TRUE,FALSE,TRUE},{1,2,3},{10,11})", [[n(1), n(11), n(3)]]],
  ["IF({TRUE,FALSE},{1,2},{10,11})", [[n(1), n(11)]]],
  ["IF({TRUE;FALSE},{1;2},{10,11})", [[n(1), n(1)], [n(10), n(11)]]],
  ["IF(TRUE,{1;2},{10,11})", [[n(1), n(1)], [n(2), n(2)]]],
  ["IF({TRUE,#N/A,FALSE},1,0)", [[n(1), na, n(0)]]],
  ["IF({TRUE,FALSE},1,1/0)", [[n(1), { kind: "error", value: "#DIV/0!" }]]],
  ["IF({TRUE,FALSE},{1,2})", [[n(1), { kind: "boolean", value: false }]]],
  ["IF({TRUE,FALSE},{1,2},)", [[n(1), n(0)]]]
])("selects Excel IF elements with broadcasting and local errors: %s", (expression, expected) => {
  expect(calculate(expression, expected.length, expected[0]!.length)).toEqual(expected);
  expect(calculate(`ROWS(${expression})`)).toEqual([[n(expected.length)]]);
  expect(calculate(`COLUMNS(${expression})`)).toEqual([[n(expected[0]!.length)]]);
});

it.each(["IF({TRUE;FALSE;TRUE},{1,2},{7,8})", "IF({TRUE,FALSE},{1,2,3,4},{10,11,12,13})",
  'IF({TRUE,FALSE,TRUE},{1,2,3},{"A"})'])("keeps native array shape rejection separate from standard XLSX identity: %s", expression => {
  expect(calculate(expression, 1, 1, gnumericGrammar)).toEqual([[{ kind: "error", value: "#VALUE!" }]]);
  const parsed = parseExpression(expression, { position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const exported = serializeExpression(parsed.document, excelGrammar, false, true);
  expect(exported).toBe(`=${expression}`);
  expect(calculate(exported)).toEqual([[n(1)]]);
  // Previously exported private formulas still import with native semantics.
  expect(calculate(`=_xlfngnumeric.${expression}`)).toEqual([[{ kind: "error", value: "#VALUE!" }]]);
});

it.each([excelGrammar, gnumericGrammar])("preserves scalar short-circuiting with $id IF", grammar => {
  const parsed = parseExpression("IF(TRUE,7,1/0)", { grammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [{ row: 0, column: 0,
    formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" }
  }] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual(n(7));
});

it("bounds the broadcast result before allocating it", () => {
  expect(() => calculate("IF(SEQUENCE(11),SEQUENCE(1,10),0)")).toThrow("limit exceeded");
});

it("tracks the interiors of ranges with Excel IF endpoints", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: n(1) }, { row: 0, column: 1, value: n(20) },
    { row: 0, column: 2, value: n(3) },
    { row: 1, column: 0, formula: "=SUM(EXCEL.IF(TRUE,A1,A2):C1)", formulaDirty: false,
      value: n(6), cachedResult: n(6) }
  ] }] };
  const dirty = dirtyWorkbook(book, [{ sheet: "s", startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 }], context);
  expect(dirty.sheets[0]!.cells[3]!.formulaDirty).toBe(true);
  expect(recalculateWorkbook(dirty, context).sheets[0]!.cells[3]!.value).toEqual(n(24));
});
