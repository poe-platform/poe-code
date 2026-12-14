import { afterEach, expect, it, vi } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook, recalculateWorkbookSteps } from "./evaluator.js";
import * as parser from "./parser.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 100000, cells: 10000, sheets: 2, operations: 10000, workbookWork: 10000000 }
};
afterEach(() => vi.restoreAllMocks());

function workbook(rows: number, body = "r*100+c+$F$1", seed = 0): Workbook {
  return { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 5, value: { kind: "number", value: seed } },
    { row: 0, column: 6, value: { kind: "number", value: seed + 10 } }
  ], formulaGroups: [{ id: "array", kind: "array", expression: `=MAKEARRAY(${rows},4,LAMBDA(r,c,${body}))`,
    range: { startRow: 0, startColumn: 0, endRow: rows - 1, endColumn: 3 }
  }] }] };
}

it.each([64, 256])("bounds loop work independently of parsing for %i rows with cell reads", rows => {
  const parse = vi.spyOn(parser, "parseExpression");
  const target = Array.from({ length: rows * 4 }, (_, i) => ({ sheet: "s", row: Math.floor(i / 4), column: i % 4 }));
  let work = 0;
  const result = recalculateWorkbook(workbook(rows), context, true, undefined, { target, tick() { work++; } });
  expect(parse).toHaveBeenCalledTimes(1);
  for (const cell of result.sheets[0]!.cells.filter(cell => cell.formulaGroup))
    expect(cell.value).toEqual({ kind: "number", value: (cell.row + 1) * 100 + cell.column + 1 });
  // Parser caching alone still walks the completed loop prefix at every read.
  expect(work).toBeLessThan(rows * 4 * 100);
});

it("keeps distinct references and volatile results fresh across calculations", () => {
  const random = vi.fn(() => 0.5);
  for (const seed of [0, 1]) {
    const input = workbook(16, "r*100+c+RAND()+IF(c=1,$F$1,$G$1)", seed);
    const result = recalculateWorkbook(input, { ...context, random: { next: random } }, true);
    expect(result.sheets[0]!.formulaGroups).toEqual(input.sheets[0]!.formulaGroups);
    for (const cell of result.sheets[0]!.cells.filter(cell => cell.formulaGroup)) {
      expect(cell.value).toEqual({ kind: "number", value: (cell.row + 1) * 100 + cell.column + 1.5 + seed + (cell.column === 0 ? 0 : 10) });
      expect(cell.formula).toBe(input.sheets[0]!.formulaGroups![0]!.expression);
    }
    expect(random).toHaveBeenCalledTimes((seed + 1) * 64);
  }
});

it("retains cell and work limits and yields during the array for cancellation", () => {
  expect(() => recalculateWorkbook(workbook(64), { ...context, limits: { ...context.limits, cells: 255 } }, true))
    .toThrow("formula group limit exceeded");
  const random = vi.fn(() => 0.5);
  const capabilities = { ...context, random: { next: random }, limits: { ...context.limits, workbookWork: 6000 } };
  const scalar: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "blank" }, formula: "=SUM(MAKEARRAY(256,4,LAMBDA(r,c,RAND()+$F$1)))" },
    { row: 0, column: 5, value: { kind: "number", value: 0 } }
  ] }] };
  expect(() => recalculateWorkbook(scalar, capabilities, true)).toThrow("work limit exceeded");
  expect(random.mock.calls.length).toBeGreaterThan(0);
  expect(random.mock.calls.length).toBeLessThan(1024);
  random.mockClear();
  const controller = new AbortController();
  const input = workbook(2048, "RAND()+$F$1"), before = structuredClone(input);
  const steps = recalculateWorkbookSteps(input, { ...context, signal: controller.signal, random: { next: random } }, true);
  while (random.mock.calls.length === 0) expect(steps.next().done).toBe(false);
  expect(random.mock.calls.length).toBeLessThan(8192);
  controller.abort(new Error("cancel array"));
  expect(() => steps.next()).toThrow("cancel array");
  expect(input).toEqual(before);
});

it("retains nested lambda scopes while resolving scalar reference results", () => {
  const input = workbook(2, "SUM(MAKEARRAY(1,2,LAMBDA(x,y,r*100+c+$F$1+y)))", 3);
  const result = recalculateWorkbook(input, context, true);
  for (const cell of result.sheets[0]!.cells.filter(cell => cell.formulaGroup))
    expect(cell.value).toEqual({ kind: "number", value: 2 * ((cell.row + 1) * 100 + cell.column + 4) + 3 });
  const references = recalculateWorkbook(workbook(2, "$F$1", 7), context, true);
  expect(references.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value))
    .toEqual(Array.from({ length: 8 }, () => ({ kind: "number", value: 7 })));
});

it("refreshes circular seeds on each MAKEARRAY iteration", () => {
  const input: Workbook = { iteration: { enabled: true, maximum: 100, tolerance: 1e-10 }, sheets: [{
    id: "s", name: "S", cells: [{ row: 0, column: 0, value: { kind: "number", value: 0 },
      formula: "=SUM(MAKEARRAY(1,2,LAMBDA(r,c,A1/4+1)))" }]
  }] };
  expect(recalculateWorkbook(input, context, true).sheets[0]!.cells[0]!.value)
    .toMatchObject({ kind: "number", value: expect.closeTo(4, 9) });
});

it("stops on a nested array before invoking later callbacks", () => {
  const random = vi.fn(() => 0.5);
  const result = recalculateWorkbook(workbook(1, "IF(c=1,$F$1:$G$1,RAND())"), { ...context, random: { next: random } }, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value))
    .toEqual(Array.from({ length: 4 }, () => ({ kind: "error", value: "#CALC!" })));
  // Array IF evaluates both branches, but only for the first callback.
  expect(random).toHaveBeenCalledTimes(1);
});
