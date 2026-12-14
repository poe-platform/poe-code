import { describe, expect, it, vi } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook, recalculateWorkbookSteps } from "./evaluator.js";
import { setCellText } from "../workbook/updates/index.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 100000, cells: 10000, sheets: 2, operations: 10000, workbookWork: 10000000 }
};

describe.each([false, true])("FILTER cell dependencies (horizontal=%s)", horizontal => {
  it.each([0, 1, 64, 128])("bounds mask and output work for %i accepted positions", accepted => {
    const input: Workbook = { sheets: [{ id: "s", name: "S", cells: [
      ...Array.from({ length: 512 }, (_, index) => ({
        row: horizontal ? index % 4 : Math.floor(index / 4),
        column: horizontal ? Math.floor(index / 4) : index % 4,
        value: { kind: "number" as const, value: index + 1 }
      })),
      ...Array.from({ length: 128 }, (_, index) => ({
        row: horizontal ? 5 : index, column: horizontal ? index : 5,
        value: { kind: "blank" as const }, formula: `=${index < accepted ? 1 : 0}`
      })),
      { row: 6, column: 6, value: { kind: "blank" }, formula:
        horizontal ? '=SUM(EXCEL.FILTER(A1:DX4,A6:DX6,0))' : '=SUM(EXCEL.FILTER(A1:D128,F1:F128,0))' }
    ] }] };
    let work = 0;
    const result = recalculateWorkbook(input, context, true, undefined, {
      target: { sheet: "s", row: 6, column: 6 }, tick() { work++; }
    });
    expect(result.sheets[0]!.cells.at(-1)!.value).toEqual({ kind: "number", value: accepted * 4 * (accepted * 4 + 1) / 2 });
    // Include the evaluator's real work, not only dependency or parser calls.
    expect(work).toBeLessThan(128 * 100 + accepted * 4 * 40);
  });
});

it.each([
  ['="true"', '=FALSE', { kind: "number", value: 0.5 }, 1],
  ['=-2', '=0', { kind: "number", value: 0.5 }, 1],
  ['=TRUE', '=#N/A', { kind: "error", value: "#N/A" }, 0],
  ['="invalid"', '=#N/A', { kind: "error", value: "#VALUE!" }, 0],
  ['=FALSE', '=TRUE', { kind: "error", value: "#DIV/0!" }, 0]
] as const)("keeps include coercion, error order and lazy source reads: %s, %s", (first, second, expected, calls) => {
  const next = vi.fn(() => 0.5);
  const input: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "blank" }, formula: "=RAND()" },
    { row: 1, column: 0, value: { kind: "blank" }, formula: "=1/0" },
    { row: 0, column: 1, value: { kind: "blank" }, formula: first },
    { row: 1, column: 1, value: { kind: "blank" }, formula: second },
    { row: 0, column: 3, value: { kind: "blank" }, formula: "=SUM(EXCEL.FILTER(A1:A2,B1:B2,RAND()))" }
  ] }] };
  const result = recalculateWorkbook(input, { ...context, random: { next } }, true, undefined,
    { target: { sheet: "s", row: 0, column: 3 } });
  expect(result.sheets[0]!.cells.at(-1)!.value).toEqual(expected);
  expect(next).toHaveBeenCalledTimes(calls);
});

it("retains nested lambda scopes and volatile results only for the current calculation", () => {
  const next = vi.fn(() => 0.5);
  const input: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 7 } },
    { row: 0, column: 1, value: { kind: "number", value: 1 } },
    { row: 1, column: 1, value: { kind: "number", value: 0 } },
    { row: 2, column: 1, value: { kind: "number", value: 1 } },
    { row: 0, column: 3, value: { kind: "blank" }, formula:
      "=SUM(MAP({1,2},LAMBDA(x,SUM(EXCEL.FILTER(MAKEARRAY(3,1,LAMBDA(r,c,x+r+RAND()+$A$1)),B1:B3,A1)))))" }
  ] }] };
  let book = input;
  for (let pass = 1; pass <= 2; pass++) {
    book = recalculateWorkbook(book, { ...context, random: { next } }, true);
    expect(book.sheets[0]!.cells.at(-1)!.value).toEqual({ kind: "number", value: 44 });
    expect(book.sheets[0]!.cells.at(-1)!.formula).toBe(input.sheets[0]!.cells.at(-1)!.formula);
    expect(next).toHaveBeenCalledTimes(pass * 6);
  }
});

it("retains horizontal output positions, types and formulas across source edits", () => {
  let book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "blank" }, formula: "=F1+1" },
    { row: 0, column: 1, value: { kind: "error", value: "#N/A" } },
    { row: 0, column: 2, value: { kind: "string", value: "east" } },
    { row: 1, column: 2, value: { kind: "blank" }, formula: "=TRUE" },
    ...["=TRUE", "=FALSE", "=-2"].map((formula, column) => ({ row: 3, column, formula, value: { kind: "blank" as const } })),
    { row: 0, column: 5, value: { kind: "number", value: 7 } }
  ], formulaGroups: [{ id: "filter", kind: "array", expression: "=EXCEL.FILTER(A1:C2,A4:C4)",
    range: { startRow: 0, endRow: 1, startColumn: 7, endColumn: 8 } }] }] };
  book = recalculateWorkbook(book, context, true);
  for (const value of [7, 12]) {
    book = setCellText(book, { sheet: "s", startRow: 0, endRow: 0, startColumn: 5, endColumn: 5 }, String(value), context);
    book = recalculateWorkbook(book, context);
    expect(book.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value)).toEqual([
      { kind: "number", value: value + 1 }, { kind: "string", value: "east" },
      { kind: "number", value: 0 }, { kind: "boolean", value: true }
    ]);
    expect(book.sheets[0]!.cells.filter(cell => cell.formulaGroup).every(cell => cell.formula === "=EXCEL.FILTER(A1:C2,A4:C4)")).toBe(true);
  }
});

it("resizes spills after edits, retains blank-to-zero conversion and respects user blockers", () => {
  let book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 7 } },
    { row: 2, column: 0, value: { kind: "number", value: 9 } },
    ...[1, 0, 1].map((value, row) => ({ row, column: 1, value: { kind: "number" as const, value } }))
  ], formulaGroups: [{ id: "filter", kind: "array", dynamic: true, expression: "=EXCEL.FILTER(A1:A3,B1:B3,0)",
    range: { startRow: 0, endRow: 0, startColumn: 3, endColumn: 3 } }] }] };
  book = recalculateWorkbook(book, context, true);
  expect(book.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value))
    .toEqual([7, 9].map(value => ({ kind: "number", value })));
  book = setCellText(book, { sheet: "s", startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 }, "1", context);
  book = recalculateWorkbook(book, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value))
    .toEqual([7, 0, 9].map(value => ({ kind: "number", value })));
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells).toEqual(book.sheets[0]!.cells);
  book = setCellText(book, { sheet: "s", startRow: 1, endRow: 1, startColumn: 3, endColumn: 3 }, "999", context);
  book = recalculateWorkbook(book, context, true);
  expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 3)!.value)
    .toEqual({ kind: "error", value: "#SPILL!" });
  expect(book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 3)!.value)
    .toEqual({ kind: "number", value: 999 });
});

it("refreshes circular seeds and preserves dependency depth limits", () => {
  const circular: Workbook = { iteration: { enabled: true, maximum: 100, tolerance: 1e-10 }, sheets: [{
    id: "s", name: "S", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 0 }, formula: "=SUM(EXCEL.FILTER(A1:B1,{1,1}))/4+1" },
      { row: 0, column: 1, value: { kind: "number", value: 2 } }
    ]
  }] };
  expect(recalculateWorkbook(circular, context, true).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "number", value: expect.closeTo(2, 9) });
  const chain: Workbook = { sheets: [{ id: "s", name: "S", cells: Array.from({ length: 256 }, (_, row) => ({
    row, column: 0, value: { kind: "blank" }, formula: row === 255 ? "=1" : `=EXCEL.FILTER(A${row + 2},TRUE)+1`
  })) }] };
  expect(recalculateWorkbook(chain, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 256 });
  expect(() => recalculateWorkbook(chain, { ...context, limits: { ...context.limits, formulaDependencyDepth: 128 } }, true))
    .toThrow("formula dependency depth limit exceeded");
});

it("enforces output and work limits and permits cancellation during output construction", () => {
  const next = vi.fn(() => 0.5);
  const input: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 1, value: { kind: "blank" }, formula: "=SUM(EXCEL.FILTER(A1:A2048,SEQUENCE(2048)>0))" },
    ...Array.from({ length: 2048 }, (_, row) => ({ row, column: 0, value: { kind: "blank" as const }, formula: "=RAND()" }))
  ] }] };
  const before = structuredClone(input);
  const capabilities = { ...context, random: { next } };
  expect(() => recalculateWorkbook(input, { ...capabilities, limits: { ...context.limits, workbookWork: 30000 } }, true))
    .toThrow("work limit exceeded");
  expect(next.mock.calls.length).toBeGreaterThan(0);
  expect(next.mock.calls.length).toBeLessThan(2048);
  next.mockClear();
  const controller = new AbortController();
  const steps = recalculateWorkbookSteps(input, { ...capabilities, signal: controller.signal }, true);
  while (!next.mock.calls.length) expect(steps.next().done).toBe(false);
  expect(next.mock.calls.length).toBeLessThan(2048);
  controller.abort(new Error("cancel filter output"));
  expect(() => steps.next()).toThrow("cancel filter output");
  expect(input).toEqual(before);
  const large: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 5, value: { kind: "blank" }, formula: "=SUM(EXCEL.FILTER(A1:D128,SEQUENCE(128)))" }
  ] }] };
  expect(() => recalculateWorkbook(large, { ...context, limits: { ...context.limits, cells: 256 } }, true))
    .toThrow("array limit exceeded");
});
