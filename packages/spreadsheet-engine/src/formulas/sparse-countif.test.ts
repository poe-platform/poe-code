import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000, workbookWork: 10000 }
};
function workbook(formulas: string[], cells: Cell[] = []): Workbook {
  return { sheets: [{ id: "s", name: "S", size: { rows: 1048576, columns: 256 }, cells: [
    ...formulas.map((formula, row): Cell => ({ row, column: 2, formula: `=${formula}`, value: { kind: "blank" } })), ...cells
  ] }] };
}
const statuses: Cell[] = ["Status", "OK", "Pending"].map((value, row) => ({ row, column: 0, value: { kind: "string", value } }));

it("recalculates 24 whole-column counts within the same work and allocation budgets as bounded counts", () => {
  for (const range of ["A1:A3", "A:A"]) {
    const book = workbook(Array.from({ length: 24 }, () => `COUNTIF(${range},"OK")`), statuses);
    const result = recalculateWorkbook(book, context, true);
    expect(result.sheets[0]!.cells.slice(0, 24).map(cell => cell.value)).toEqual(Array.from({ length: 24 }, () => ({ kind: "number", value: 1 })));
  }
});

it.each([[100, 10000], [2000000, 10000]])("counts the full blank tail with cells=%i and work=%i", (cells, workbookWork) => {
  const result = recalculateWorkbook(workbook(['COUNTIF(A:A,"")', 'COUNTIF(A:A,"<>")'], statuses), {
    ...context, limits: { ...context.limits, cells, workbookWork }
  }, true);
  expect(result.sheets[0]!.cells.slice(0, 2).map(cell => cell.value)).toEqual([
    { kind: "number", value: 1048573 }, { kind: "number", value: 3 }
  ]);
});

it.each([
  ['""', 1048569], ['"="', 1048568], ['"<>"', 8], ['"<>OK"', 1048575],
  ['"O*"', 1], ['"~*"', 1], ['0', 1], ['TRUE', 1], ['NA()', 1], ['A5', 1], ['B1', 0]
])("preserves literal and referenced criterion %s across missing, blank, formula, and error cells", (condition, expected) => {
  const book = workbook([`COUNTIF(A:A,${condition})`], [
    ...statuses,
    { row: 3, column: 0, value: { kind: "blank" } },
    { row: 4, column: 0, formula: "=NA()", value: { kind: "blank" } },
    { row: 5, column: 0, formula: '=""', value: { kind: "blank" } },
    { row: 6, column: 0, value: { kind: "number", value: 0 } },
    { row: 7, column: 0, value: { kind: "boolean", value: true } },
    { row: 1048575, column: 0, value: { kind: "string", value: "*" } }
  ]);
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
});

it("retains dependencies on new cells at the far end of the logical range", () => {
  const book = recalculateWorkbook(workbook(['COUNTIF(A:A,"OK")'], statuses), context, true);
  const changed: Workbook = { ...book, sheets: [{ ...book.sheets[0]!, cells: [...book.sheets[0]!.cells,
    { row: 1048575, column: 0, value: { kind: "string", value: "OK" } }
  ] }] };
  const result = recalculateWorkbook(changed, context, false, undefined, {
    changed: { sheet: "s", row: 1048575, column: 0 }, target: { sheet: "s", row: 0, column: 2 }
  });
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 2 });
});

it("retains cancellation and work accounting during stored formula evaluation", () => {
  const book = workbook(['COUNTIF(A:A,"OK")'], [{ row: 1048575, column: 0, formula: '="OK"', value: { kind: "blank" } }]);
  let evaluating = false;
  expect(() => recalculateWorkbook(book, context, true, undefined, {
    target: { sheet: "s", row: 0, column: 2 }, tick() { if (evaluating) throw new Error("work exhausted"); }
  }, position => { if (position.column === 0) evaluating = true; })).toThrow("work exhausted");
  const controller = new AbortController();
  expect(() => recalculateWorkbook(book, { ...context, signal: controller.signal }, true, undefined, undefined,
    position => { if (position.column === 0) controller.abort(new Error("cancelled")); })).toThrow("cancelled");
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 1 } }, true)).toThrow("work limit");
});

it("retains array criteria and matrix inputs", () => {
  const book = workbook(['COUNTIF({"OK","Pending"},"OK")'], statuses);
  const result = recalculateWorkbook({ ...book, sheets: [{ ...book.sheets[0]!, formulaGroups: [{
    id: "array", kind: "array", expression: 'SUM(COUNTIF(A:A,{"OK","Pending"}))',
    range: { startRow: 1, endRow: 1, startColumn: 2, endColumn: 2 }
  }] }] }, context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.formulaGroup === "array")!.value).toEqual({ kind: "number", value: 2 });
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 1 });
});

it("counts blanks across multiple sheets and columns without allocating the range", () => {
  const book = workbook(['COUNTIF(S:T!A:B,"")'], statuses);
  const result = recalculateWorkbook({ ...book, sheets: [...book.sheets, {
    id: "t", name: "T", size: { rows: 1048576, columns: 256 }, cells: [
      { row: 1048575, column: 1, value: { kind: "string", value: "OK" } }
    ]
  }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 4194300 });
});

it("includes temporary TABLE inputs absent from worksheet storage", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "S", size: { rows: 1048576, columns: 256 }, cells: [
    { row: 0, column: 0, formula: '=COUNTIF(D:D,"OK")', value: { kind: "blank" } },
    { row: 0, column: 1, value: { kind: "string", value: "OK" } },
    { row: 1, column: 0, value: { kind: "number", value: 0 } }
  ], formulaGroups: [{ id: "table", kind: "array", expression: "=TABLE(D1,E1)",
    range: { startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 } }] }] };
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.formulaGroup === "table")!.value).toEqual({ kind: "number", value: 1 });
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 0 });
});

it("evaluates unsorted stored formulas in row-major order even after a matching error", () => {
  const book = workbook(['COUNTIF(A:A,NA())'], [
    { row: 1048575, column: 0, formula: '=1/0', value: { kind: "blank" } },
    { row: 1, column: 0, formula: '=NA()', value: { kind: "blank" } }
  ]);
  const evaluated: number[] = [];
  const result = recalculateWorkbook(book, context, true, undefined, undefined,
    position => { if (position.column === 0) evaluated.push(position.row); });
  expect(evaluated).toEqual([1, 1048575]);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 1 });
});
