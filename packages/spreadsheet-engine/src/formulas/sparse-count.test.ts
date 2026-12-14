import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000, workbookWork: 3000 }
};
const inputs: Cell[] = [1, 2, 3].map((value, row) => ({ row, column: 0, value: { kind: "number", value } }));
function workbook(formula: string, cells: Cell[] = inputs): Workbook {
  return { sheets: [{ id: "s", name: "S", size: { rows: 1048576, columns: 256 }, cells: [
    { row: 0, column: 1, formula: `=${formula}`, value: { kind: "blank" } }, ...cells
  ] }] };
}

it.each([100, 2000000])("counts three inputs in bounded and full-column ranges with fixed work and cells=%i", cells => {
  for (const range of ["A1:A3", "A1:A1048576", "A:A"]) {
    const result = recalculateWorkbook(workbook(`COUNT(${range})`), { ...context, limits: { ...context.limits, cells } }, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 3 });
    expect(result.sheets[0]!.cells).toHaveLength(4);
  }
});

it("invalidates the full logical dependency after inserting a last-row value and retains it on recalculation", () => {
  const book = recalculateWorkbook(workbook("COUNT(A1:A1048576)"), context, true);
  const changed: Workbook = { ...book, sheets: [{ ...book.sheets[0]!, cells: [...book.sheets[0]!.cells,
    { row: 1048575, column: 0, value: { kind: "number", value: 11 } }
  ] }] };
  const updated = recalculateWorkbook(changed, context, false, undefined, {
    changed: { sheet: "s", row: 1048575, column: 0 }, target: { sheet: "s", row: 0, column: 1 }
  });
  for (const result of [updated, recalculateWorkbook(updated, context, true)]) {
    expect(result.sheets[0]!.cells[0]).toMatchObject({ formula: "=COUNT(A1:A1048576)", value: { kind: "number", value: 4 } });
  }
});

it.each([
  ["COUNT(A1:A1048576)", 3], ["EXCEL.COUNT(A1:A1048576)", 3],
  ["COUNT((A1:A1048576,A1:A3))", 6], ["COUNT(C1:C1048576)", 0],
  ['COUNT(A1:A1048576,TRUE,"2",1/0)', 5],
  ['EXCEL.COUNT(A1:A1048576,TRUE,"2","invalid",1/0)', 5],
  ['COUNT({"text",TRUE,4,#N/A})', 1],
  ["COUNTA(A1:A7)", 6], ["AVERAGE(A1:A7)", "#N/A"], ["MIN(A1:A7)", "#N/A"], ["MAX(A1:A7)", "#N/A"],
  ["AVERAGE(A1:A5)", 2], ["MIN(A1:A5)", 1], ["MAX(A1:A5)", 3]
] as const)("preserves aggregate semantics for %s", (formula, expected) => {
  const result = recalculateWorkbook(workbook(formula, [...inputs,
    { row: 3, column: 0, value: { kind: "string", value: "4" } },
    { row: 4, column: 0, value: { kind: "boolean", value: true } },
    { row: 5, column: 0, value: { kind: "error", value: "#N/A" } },
    { row: 6, column: 0, value: { kind: "blank" } }
  ]), context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof expected === "number" ? "number" : "error", value: expected });
});

it("evaluates stored formulas across sheets, ignoring errors without skipping later numeric values", () => {
  const book = workbook("COUNT(S:T!A1:A1048576)");
  const evaluated: string[] = [];
  const result = recalculateWorkbook({ ...book, sheets: [...book.sheets, { id: "t", name: "T", size: { rows: 1048576, columns: 256 }, cells: [
    { row: 1048575, column: 0, formula: "=11", value: { kind: "blank" } },
    { row: 4, column: 0, formula: "=NA()", value: { kind: "blank" } }
  ] }] }, context, true, undefined, undefined, position => evaluated.push(`${position.sheet}:${position.row}`));
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 4 });
  expect(evaluated).toEqual(["s:0", "t:4", "t:1048575"]);
});

it("retains limits and cancellation during stored formula evaluation without changing the source", () => {
  const book = workbook("COUNT(A1:A1048576)", [...inputs,
    { row: 1048575, column: 0, formula: "=11", value: { kind: "blank" } }
  ]);
  const original = structuredClone(book);
  let evaluating = false;
  expect(() => recalculateWorkbook(book, context, true, undefined, {
    target: { sheet: "s", row: 0, column: 1 },
    tick() { if (evaluating) throw new Error("work exhausted"); }
  }, position => { if (position.column === 0) evaluating = true; })).toThrow("work exhausted");
  const controller = new AbortController();
  expect(() => recalculateWorkbook(book, { ...context, signal: controller.signal }, true, undefined, undefined,
    position => { if (position.column === 0) controller.abort(new Error("cancelled")); })).toThrow("cancelled");
  expect(book).toEqual(original);
  expect(() => recalculateWorkbook(workbook("COUNT(A1:A1048576,A1:A1048576)"), {
    ...context, limits: { ...context.limits, cells: 4 }
  }, true)).toThrow("array limit");
});
