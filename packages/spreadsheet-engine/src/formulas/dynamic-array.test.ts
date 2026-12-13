import { afterEach, expect, it, vi } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook, recalculateWorkbookSteps } from "./evaluator.js";
import { setCellText } from "../workbook/updates/index.js";
import * as parser from "./parser.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 10000, sheets: 2, operations: 100000 } };
afterEach(() => vi.restoreAllMocks());
function workbook(rows = 3, columns = 3, dynamic = true): Workbook {
  const expression = "=MAKEARRAY($E$1,$E$2,LAMBDA(r,c,r*c))";
  const group = { id: "a", kind: "array" as const, dynamic, expression,
    range: { startRow: 0, endRow: 2, startColumn: 0, endColumn: 2 } };
  return { sheets: [{ id: "s", name: "S", formulaGroups: [group], cells: [
    ...["=SUM(ANCHORARRAY(A1))", "=ROWS(ANCHORARRAY(A1))", "=COLUMNS(ANCHORARRAY(A1))", "=SUM(A1:D5)"].map((formula, row): Cell =>
      ({ row, column: 6, formula, value: { kind: "number", value: -1 } })),
    ...Array.from({ length: 9 }, (_, index): Cell => ({ row: Math.floor(index / 3), column: index % 3,
      formulaGroup: "a", ...(index === 0 ? { formula: expression } : {}),
      value: { kind: "number", value: (Math.floor(index / 3) + 1) * (index % 3 + 1) } })),
    { row: 0, column: 4, value: { kind: "number", value: rows } },
    { row: 1, column: 4, value: { kind: "number", value: columns } }
  ] }] };
}
function value(book: Workbook, row: number, column: number) {
  return book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)?.value ?? { kind: "blank" };
}
it.each([[1, 2], [5, 4]])("resizes a dynamic array to %sx%s and recalculates earlier consumers", (rows, columns) => {
  const input = workbook(rows, columns), before = structuredClone(input);
  const result = recalculateWorkbook(input, context, true);
  expect(result.sheets[0]!.formulaGroups![0]!.range).toEqual({ startRow: 0, startColumn: 0, endRow: rows - 1, endColumn: columns - 1 });
  for (let row = 0; row < 5; row++) for (let column = 0; column < 4; column++)
    expect(value(result, row, column), `${row}:${column}`).toEqual(row < rows && column < columns
      ? { kind: "number", value: (row + 1) * (column + 1) } : { kind: "blank" });
  for (const [row, expected] of [rows * (rows + 1) * columns * (columns + 1) / 4, rows, columns, rows * (rows + 1) * columns * (columns + 1) / 4].entries())
    expect(value(result, row, 6)).toEqual({ kind: "number", value: expected });
  expect(input).toEqual(before);
});
it.each([[3, 1], [1, 1]])("retains a user blocker at %s:%s and clears only generated cells", (row, column) => {
  const input = setCellText(workbook(5, 3), { sheet: "s", startRow: row, endRow: row, startColumn: column, endColumn: column }, "999", context);
  const result = recalculateWorkbook(input, context, true);
  expect(value(result, 0, 0)).toEqual({ kind: "error", value: "#SPILL!" });
  expect(value(result, row, column)).toEqual({ kind: "number", value: 999 });
  expect(value(result, 0, 1)).toEqual({ kind: "blank" });
  expect(result.sheets[0]!.formulaGroups![0]!.range).toEqual({ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 });
});
it("keeps legacy arrays fixed", () => {
  const result = recalculateWorkbook(workbook(5, 4, false), context, true);
  expect(result.sheets[0]!.formulaGroups![0]!.range.endRow).toBe(2);
  expect(value(result, 3, 0)).toEqual({ kind: "blank" });
});
it("resizes repeatedly from dirty inputs without forcing unrelated formulas", () => {
  let book = recalculateWorkbook(workbook(), context, true);
  for (const [rows, columns] of [[1, 2], [5, 4], [2, 1]]) {
    for (const [row, number] of [rows, columns].entries()) book = setCellText(book,
      { sheet: "s", startRow: row, endRow: row, startColumn: 4, endColumn: 4 }, String(number), context);
    book = recalculateWorkbook(book, context);
    expect(value(book, 0, 6)).toEqual({ kind: "number", value: rows! * (rows! + 1) * columns! * (columns! + 1) / 4 });
    expect(value(book, rows!, 0)).toEqual({ kind: "blank" });
  }
});
it("parses once and admits the new extent against cell, work and parser budgets", () => {
  const parse = vi.spyOn(parser, "parseExpression");
  recalculateWorkbook(workbook(5, 4), context, true);
  expect(parse.mock.calls.filter(([source]) => source.startsWith("=MAKEARRAY"))).toHaveLength(1);
  expect(() => recalculateWorkbook(workbook(5, 4), { ...context, limits: { ...context.limits, cells: 24 } }, true)).toThrow("limit exceeded");
  expect(() => recalculateWorkbook(workbook(5, 4), { ...context, limits: { ...context.limits, workbookWork: 100 } }, true)).toThrow("limit exceeded");
  expect(() => recalculateWorkbook(workbook(), { ...context, limits: { ...context.limits, formulaDepth: 2 } }, true)).toThrow("formula depth limit exceeded");
});
it("leaves input unchanged when cancelled during growth", () => {
  const input = workbook(2000, 3), before = structuredClone(input), controller = new AbortController();
  const steps = recalculateWorkbookSteps(input, { ...context, signal: controller.signal }, true);
  expect(steps.next().done).toBe(false);
  controller.abort(new Error("resize cancelled"));
  expect(() => steps.next()).toThrow("resize cancelled");
  expect(input).toEqual(before);
});
it("refreshes direct future-cell consumers and their dependents without evaluating unrelated caches", () => {
  const input = workbook(5, 4);
  const book: Workbook = { ...input, sheets: [{ ...input.sheets[0]!, cells: [
    { row: 0, column: 7, formula: "=D5+1", value: { kind: "number", value: -1 } },
    { row: 1, column: 7, formula: "=H1+1", value: { kind: "number", value: -2 } },
    { row: 2, column: 7, formula: "=1/0", value: { kind: "number", value: 42 } },
    ...input.sheets[0]!.cells.map(cell => cell.formulaGroup === "a" ? { ...cell, formulaDirty: true } : cell)
  ] }] };
  const result = recalculateWorkbook(book, context);
  expect(value(result, 0, 7)).toEqual({ kind: "number", value: 21 });
  expect(value(result, 1, 7)).toEqual({ kind: "number", value: 22 });
  expect(value(result, 2, 7)).toEqual({ kind: "number", value: 42 });
});
it.each(["merge", "edge"])("reports a %s obstruction without changing the source", obstruction => {
  const input = workbook(obstruction === "edge" ? 129 : 5, 4);
  const book: Workbook = { ...input, sheets: [{ ...input.sheets[0]!, ...(obstruction === "merge"
    ? { merges: [{ startRow: 3, endRow: 3, startColumn: 0, endColumn: 1 }] }
    : { size: { rows: 128, columns: 128 } }) }] };
  expect(value(recalculateWorkbook(book, context, true), 0, 0)).toEqual({ kind: "error", value: "#SPILL!" });
});
it("retains typed spill values and formatting on cleared cells", () => {
  const input = workbook(1, 2), expression = '={TRUE,"text"}';
  const book: Workbook = { ...input, sheets: [{ ...input.sheets[0]!, formulaGroups: input.sheets[0]!.formulaGroups!.map(group => ({ ...group, expression })),
    cells: input.sheets[0]!.cells.map(cell => cell.formulaGroup === "a" ? { ...cell, ...(cell.formula ? { formula: expression } : {}),
      format: "0.00", style: { marker: "retained" } } : cell) }] };
  const result = recalculateWorkbook(book, context, true);
  expect(value(result, 0, 0)).toEqual({ kind: "boolean", value: true });
  expect(value(result, 0, 1)).toEqual({ kind: "string", value: "text" });
  expect(result.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 1)).toMatchObject({
    value: { kind: "blank" }, format: "0.00", style: { marker: "retained" }
  });
});
it("retries a blocked spill after its obstruction is cleared without forcing recalculation", () => {
  const at = { sheet: "s", startRow: 3, endRow: 3, startColumn: 1, endColumn: 1 };
  const blocked = recalculateWorkbook(setCellText(workbook(5, 3), at, "999", context), context, true);
  expect(value(blocked, 0, 0)).toEqual({ kind: "error", value: "#SPILL!" });
  const result = recalculateWorkbook(setCellText(blocked, at, "", context), context);
  expect(value(result, 4, 2)).toEqual({ kind: "number", value: 15 });
  expect(value(result, 0, 6)).toEqual({ kind: "number", value: 90 });
});
