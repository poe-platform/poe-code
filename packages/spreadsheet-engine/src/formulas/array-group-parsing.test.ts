import { afterEach, expect, it, vi } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook, recalculateWorkbookSteps } from "./evaluator.js";
import * as parser from "./parser.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 10000, sheets: 2, operations: 10000 }
};
afterEach(() => vi.restoreAllMocks());

function workbook(rows: number): Workbook {
  return { sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{
    id: "array", kind: "array", expression: `=MAKEARRAY(${rows},4,LAMBDA(r,c,r*100+c))`,
    range: { startRow: 0, startColumn: 0, endRow: rows - 1, endColumn: 3 }
  }] }] };
}

it.each([1, 64])("parses one array group once per recalculation with %s rows", rows => {
  const parse = vi.spyOn(parser, "parseExpression");
  const input = workbook(rows);
  for (let pass = 0; pass < 2; pass++) {
    const result = recalculateWorkbook(input, context, true);
    expect(result.sheets[0]!.formulaGroups).toEqual(input.sheets[0]!.formulaGroups);
    for (const cell of result.sheets[0]!.cells)
      expect(cell.value).toEqual({ kind: "number", value: (cell.row + 1) * 100 + cell.column + 1 });
    expect(parse).toHaveBeenCalledTimes(pass + 1);
  }
});

it("keeps identical group IDs on separate sheets and origins independent", () => {
  const parse = vi.spyOn(parser, "parseExpression");
  const input: Workbook = { sheets: [0, 1].map(index => ({
    id: `s${index}`, name: `S${index}`, cells: [
      { row: index, column: 0, value: { kind: "number", value: 10 + index } }
    ], formulaGroups: [{ id: "array", kind: "array", expression: `=A${index + 1}+{1,2}`,
      range: { startRow: index, endRow: index, startColumn: 1, endColumn: 2 } }]
  })) };
  const result = recalculateWorkbook(input, context, true);
  expect(parse).toHaveBeenCalledTimes(2);
  for (const [index, sheet] of result.sheets.entries())
    expect(sheet.cells.filter(cell => cell.formulaGroup).map(cell => cell.value))
      .toEqual([11 + index, 12 + index].map(value => ({ kind: "number", value })));
});

it("retains cell admission, work limits and cancellation between array checkpoints", () => {
  expect(() => recalculateWorkbook(workbook(64), { ...context, limits: { ...context.limits, cells: 255 } }, true))
    .toThrow("formula group limit exceeded");
  expect(() => recalculateWorkbook(workbook(64), { ...context, limits: { ...context.limits, workbookWork: 300 } }, true))
    .toThrow("work limit exceeded");
  const controller = new AbortController();
  const steps = recalculateWorkbookSteps(workbook(512), { ...context, signal: controller.signal }, true);
  expect(steps.next().done).toBe(false);
  controller.abort(new Error("array cancelled"));
  expect(() => steps.next()).toThrow("array cancelled");
});

it.each([true, false])("retains array string conventions (%s) for a shared parsed root", arrayStringLiterals => {
  const input: Workbook = { sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{
    id: "array", kind: "array", expression: '={"1","TRUE"}', arrayStringLiterals,
    range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }
  }] }] };
  expect(recalculateWorkbook(input, context, true).sheets[0]!.cells.map(cell => cell.value)).toEqual(
    arrayStringLiterals ? [{ kind: "string", value: "1" }, { kind: "string", value: "TRUE" }]
      : [{ kind: "number", value: 1 }, { kind: "boolean", value: true }]);
});

it("applies parser depth limits to the group's first parse", () => {
  expect(() => recalculateWorkbook(workbook(2), { ...context, limits: { ...context.limits, formulaDepth: 2 } }, true))
    .toThrow("formula depth limit exceeded");
});
