import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 10000 }
};

it("reads formula syntax without evaluating error, mutual, or self references", () => {
  const formulas = ["=1+1", "=1/0", "=B4", "=FORMULATEXT(A5)"];
  const cells: Cell[] = [{ row: 0, column: 0, value: { kind: "number", value: 1 } }];
  for (const [index, formula] of formulas.entries()) cells.push({ row: index + 1, column: 0, formula, value: { kind: "blank" } });
  for (let row = 0; row < 5; row++) cells.push({ row, column: 1, formula: `=FORMULATEXT(A${row + 1})`, value: { kind: "blank" } });
  cells.push({ row: 0, column: 2, formula: "=LEN(B2)+LEN(B3)", value: { kind: "number", value: 999 } });
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells }] };
  const before = structuredClone(book);
  const result = recalculateWorkbook(book, context, true).sheets[0]!;
  expect(result.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual([
    { kind: "error", value: "#N/A" }, ...formulas.map(value => ({ kind: "string", value }))
  ]);
  expect(result.cells.find(cell => cell.row === 3 && cell.column === 0)?.value).toEqual({ kind: "string", value: "=B4" });
  expect(result.cells.find(cell => cell.row === 4 && cell.column === 0)?.value).toEqual({ kind: "string", value: "=FORMULATEXT(A5)" });
  expect(result.cells.find(cell => cell.column === 2)?.value).toEqual({ kind: "number", value: 8 });
  expect(result.cells.map(cell => cell.formula)).toEqual(cells.map(cell => cell.formula));
  expect(book).toEqual(before);

  const changed = { ...book, sheets: [{ ...book.sheets[0]!, cells: result.cells.map(cell => cell.row === 1 && cell.column === 0
    ? { ...cell, formula: "=10+20", formulaDirty: true } : cell) }] };
  const refreshed = recalculateWorkbook(changed, context).sheets[0]!;
  expect(refreshed.cells.find(cell => cell.row === 1 && cell.column === 1)?.value).toEqual({ kind: "string", value: "=10+20" });
  expect(refreshed.cells.find(cell => cell.column === 2)?.value).toEqual({ kind: "number", value: 10 });
});

it.each([
  ["FORMULATEXT(A1)", "#N/A"], ["FORMULATEXT(Z99)", "#N/A"],
  ["FORMULATEXT(42)", "#VALUE!"], ['FORMULATEXT("A1")', "#VALUE!"],
  ["FORMULATEXT(#REF!)", "#REF!"], ["FORMULATEXT(1/0)", "#DIV/0!"],
  ["FORMULATEXT()", "#N/A"], ["FORMULATEXT(A1,A2)", "#N/A"]
])("keeps errors typed for %s", (formula, value) => {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "=1+1" } },
    { row: 0, column: 1, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[1]!.value).toEqual({ kind: "error", value });
});

it("normalizes future-function display names while keeping string literals and live exports", () => {
  const position = { sheet: "s", row: 0, column: 0 };
  const source = '=IFERROR(_xlfn.FORMULATEXT(A1),"_xlfn.FORMULATEXT")';
  const parsed = parseExpression(source, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } },
    { row: 0, column: 1, formula: "=FORMULATEXT(A1)", value: { kind: "blank" } }
  ] }] };
  const result = recalculateWorkbook(book, context, true).sheets[0]!;
  for (const cell of result.cells) expect(cell.value).toEqual({ kind: "string", value: '=IFERROR(FORMULATEXT(A1),"_xlfn.FORMULATEXT")' });
  const reparsed = parseExpression(formula, { position });
  if (!reparsed.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe(source);
});

it.each(["A1:A2", "OFFSET(A1,0,0)", "INDIRECT(\"A1\")", "S!A1"])("inspects the formula selected by %s", reference => {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: "=SIN(1/16)", value: { kind: "blank" } },
    { row: 0, column: 1, formula: `=FORMULATEXT(${reference})`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[1]!.value).toEqual({ kind: "string", value: "=SIN(1/16)" });
});
