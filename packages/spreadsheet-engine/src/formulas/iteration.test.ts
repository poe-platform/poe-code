import { expect, it } from "vitest";
import type { Workbook, Cell } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 4, operations: 10000, workbookWork: 100000 } };

it.each([false, true])("converges the complete circular fee group before its total (reversed=%s)", reverse => {
  const cells: Cell[] = [
    { row: 0, column: 0, value: { kind: "number", value: 20000 } },
    ...["=(A1+A3)*0.1", "=A2", "=A1+A2"].map((formula, i): Cell => ({ row: i + 1, column: 0,
      formula, value: { kind: "number", value: i === 2 ? 100000 / 9 : 10000 / 9 } }))
  ];
  const book: Workbook = { iteration: { enabled: true, maximum: 250, tolerance: 1e-10 },
    sheets: [{ id: "s", name: "Financing", cells: reverse ? cells.reverse() : cells }] };
  const output = recalculateWorkbook(book, context, true);
  for (const [row, expected] of [[1, 20000 / 9], [2, 20000 / 9], [3, 200000 / 9]]) {
    const value = output.sheets[0]!.cells.find(cell => cell.row === row)!.value;
    expect(value.kind).toBe("number");
    if (value.kind === "number") expect(Math.abs(value.value - expected!)).toBeLessThan(1e-9);
  }
});

it("converges overlapping cycles across sheets", () => {
  const book: Workbook = { iteration: { enabled: true, maximum: 250, tolerance: 1e-10 }, sheets: [
    { id: "a", name: "First", cells: [{ row: 0, column: 0, formula: "=(Second!A1+10)/2", value: { kind: "number", value: 0 } }] },
    { id: "b", name: "Second", cells: [{ row: 0, column: 0, formula: "=(A1+First!A1)/4", value: { kind: "number", value: 0 } }] }
  ] };
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toMatchObject({ kind: "number", value: expect.closeTo(6, 9) });
  expect(result.sheets[1]!.cells[0]!.value).toMatchObject({ kind: "number", value: expect.closeTo(2, 9) });
});

it("charges repeated circular passes against the work budget", () => {
  const book: Workbook = { iteration: { enabled: true, maximum: 100000, tolerance: 0 }, sheets: [
    { id: "s", name: "S", cells: [{ row: 0, column: 0, formula: "=A1+1", value: { kind: "number", value: 0 } }] }
  ] };
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 1000 } }, true))
    .toThrow("work limit exceeded");
});

it("waits for every cycle member even when its first cell is unchanged", () => {
  const book: Workbook = { iteration: { enabled: true, maximum: 100, tolerance: 1e-10 }, sheets: [
    { id: "s", name: "S", cells: [
      { row: 0, column: 0, formula: "=10000+A2*0", value: { kind: "number", value: 10000 } },
      { row: 1, column: 0, formula: "=(A1+A2)/2", value: { kind: "number", value: 0 } }
    ] }
  ] };
  const output = recalculateWorkbook(book, context, true).sheets[0]!.cells;
  expect(output[1]!.value).toMatchObject({ kind: "number", value: expect.closeTo(10000, 9) });
});
