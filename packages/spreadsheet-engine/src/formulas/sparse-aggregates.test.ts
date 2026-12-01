import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000, workbookWork: 3000 }
};
function workbook(formula: string, cells: Cell[]): Workbook {
  return { sheets: [{ id: "s", name: "S", size: { rows: 1048576, columns: 256 }, cells: [
    { row: 0, column: 1, formula, value: { kind: "blank" } }, ...cells
  ] }] };
}

it.each([["SUM", 10], ["PRODUCT", 16]] as const)("evaluates sparse full-column %s within stored-cell budgets", (name, expected) => {
  const book = workbook(`=${name}(A1:A1048576)`, [
    { row: 1048575, column: 0, formula: "=A1*4", value: { kind: "blank" } },
    { row: 65536, column: 0, value: { kind: "boolean", value: true } },
    { row: 65535, column: 0, value: { kind: "string", value: "100" } },
    { row: 0, column: 0, value: { kind: "number", value: 2 } }
  ]);
  const evaluated: number[] = [];
  const result = recalculateWorkbook(book, context, true, undefined, undefined, position => evaluated.push(position.row));
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
  expect(evaluated).toEqual([0, 1048575]);
  const changed = { ...book, sheets: [{ ...book.sheets[0]!, cells: book.sheets[0]!.cells.map(cell =>
    cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: 3 } } : cell) }] };
  const updated = recalculateWorkbook(changed, context, false, undefined, { changed: { sheet: "s", row: 0, column: 0 }, target: { sheet: "s", row: 0, column: 1 } });
  expect(updated.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: name === "SUM" ? 15 : 36 });
});

it("preserves row-major errors and evaluates later referenced formulas", () => {
  const evaluated: number[] = [];
  const result = recalculateWorkbook(workbook("=SUM(A1:A1048576)", [
    { row: 100, column: 0, formula: "=1/0", value: { kind: "blank" } },
    { row: 1, column: 0, value: { kind: "error", value: "#N/A" } }
  ]), context, true, undefined, undefined, position => evaluated.push(position.row));
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#N/A" });
  expect(evaluated).toEqual([0, 100]);
});

it("retains work limits and cancellation during sparse traversal", () => {
  const book = workbook("=SUM(A1:A1048576)", [{ row: 0, column: 0, value: { kind: "number", value: 2 } }]);
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 1 } }, true)).toThrow("work limit");
  const controller = new AbortController();
  expect(() => recalculateWorkbook(book, { ...context, signal: controller.signal }, true, undefined, undefined, () => controller.abort(new Error("cancelled")))).toThrow("cancelled");
});

it("does not charge work for the empty million-row tail even with a permissive allocation limit", () => {
  const cells: Cell[] = [{ row: 0, column: 0, value: { kind: "number", value: 7 } }];
  for (const lastRow of [374, 1048576]) {
    const result = recalculateWorkbook(workbook(`=SUM(A1:A${lastRow})`, cells), {
      ...context, limits: { ...context.limits, cells: 2000000, workbookWork: 3000 }
    }, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 7 });
  }
});

it.each(["SUM", "PRODUCT"])("preserves empty and multi-sheet sparse %s ranges", name => {
  const empty = recalculateWorkbook(workbook(`=${name}(A1:A1048576)`, []), context, true);
  expect(empty.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 0 });
  const book = workbook(`=${name}(S:T!A1:A1048576)`, [
    { row: 1048575, column: 0, value: { kind: "error", value: "#N/A" } }
  ]);
  const result = recalculateWorkbook({ ...book, sheets: [...book.sheets, {
    id: "t", name: "T", size: { rows: 1048576, columns: 256 }, cells: [
      { row: 0, column: 0, value: { kind: "error", value: "#DIV/0!" } }
    ]
  }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#N/A" });
});
