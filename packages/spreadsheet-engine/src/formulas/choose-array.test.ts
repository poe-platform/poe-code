import { expect, it, vi } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook, recalculateWorkbookSteps } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 10000, sheets: 2, operations: 100000 }
};
const n = (value: number): CellValue => ({ kind: "number", value });
const e = (value: string): CellValue => ({ kind: "error", value });
function workbook(expression: string, rows: number, columns: number, dynamic = false): Workbook {
  return { sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{
    id: "choose", kind: "array", dynamic, expression: "=" + expression,
    range: { startRow: 0, endRow: rows - 1, startColumn: 0, endColumn: columns - 1 }
  }] }] };
}

// Microsoft CHOOSE documents evaluation of every index in an array. Numeric,
// text and error cases agree with the recorded LibreOffice 24.2.7.2 results.
it.each<[string, CellValue[][]]>([
  ["CHOOSE({1;2},5,9)", [[n(5)], [n(9)]]],
  ["CHOOSE({2,1},5,9)", [[n(9), n(5)]]],
  ["CHOOSE({1,2;2,1},5,9)", [[n(5), n(9)], [n(9), n(5)]]],
  ['CHOOSE({1;2},"left","right")', [[{ kind: "string", value: "left" }], [{ kind: "string", value: "right" }]]],
  ["CHOOSE({2;1},TRUE,FALSE)", [[{ kind: "boolean", value: false }], [{ kind: "boolean", value: true }]]],
  ["CHOOSE({1.9,2.9,0,3,-1},5,9)", [[n(5), n(9), e("#VALUE!"), e("#VALUE!"), e("#VALUE!")]]],
  ["CHOOSE({TRUE,FALSE,#N/A},5,9)", [[n(5), e("#VALUE!"), e("#N/A")]]],
  ["CHOOSE({1;2;1},5,1/0)", [[n(5)], [e("#DIV/0!")], [n(5)]]],
  ["CHOOSE({1;2},{5;6},{8;9})", [[n(5)], [n(9)]]],
  ["CHOOSE({1,2},{5;6},{8;9})", [[n(5), n(8)], [n(6), n(9)]]],
  ["CHOOSE({1;2;1},{5;6},{8;9;10})", [[n(5)], [n(9)], [e("#N/A")]]]
])("preserves selector shape and selected values: %s", (expression, expected) => {
  for (const dynamic of [false, true]) {
    const book = workbook(expression, expected.length, expected[0]!.length, dynamic);
    const calculated = recalculateWorkbook(book, context, true);
    expect(calculated.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
    expect(calculated.sheets[0]!.cells.map(cell => cell.value)).toEqual(expected.flat());
  }
});

it("evaluates each selected branch once and keeps scalar branches lazy", () => {
  const next = vi.fn(() => 0.5);
  const book = workbook("CHOOSE({1;2;1},RAND(),RAND()+1)", 3, 1);
  expect(recalculateWorkbook(book, { ...context, random: { next } }, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([n(0.5), n(1.5), n(0.5)]);
  expect(next).toHaveBeenCalledTimes(2);
  const scalar: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: "=CHOOSE(TRUE,7,A1)", value: { kind: "blank" } },
    { row: 1, column: 0, formula: "=CHOOSE(1.9,7,1/0)", value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(scalar, context, true).sheets[0]!.cells.map(cell => cell.value)).toEqual([n(7), n(7)]);
});

it("admits the broadcast matrix before allocating it and respects work limits", () => {
  const book = workbook("CHOOSE(SEQUENCE(20,1,1,0),SEQUENCE(1,20))", 1, 1, true);
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, cells: 100 } }, true))
    .toThrow("limit exceeded");
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 100 } }, true))
    .toThrow("limit exceeded");
});

it("cancels cooperative evaluation without changing the input", () => {
  const book = workbook("CHOOSE(SEQUENCE(4000,1,1,0),5)", 4000, 1, true);
  const original = structuredClone(book), controller = new AbortController();
  const steps = recalculateWorkbookSteps(book, { ...context, signal: controller.signal }, true);
  expect(steps.next().done).toBe(false);
  controller.abort(new Error("choose cancelled"));
  expect(() => steps.next()).toThrow("choose cancelled");
  expect(book).toEqual(original);
});
