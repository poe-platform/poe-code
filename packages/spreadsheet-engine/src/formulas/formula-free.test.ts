import { afterEach, expect, it, vi } from "vitest";
import { snapshotWorkbook, type Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter } from "@poe-code/xlsx-ast";
import { writePlainCsv } from "@poe-code/spreadsheet-format-csv/text-export";
import type { CapabilityContext } from "../contracts.js";
import { WORK_QUANTUM, runCooperatively } from "../cooperative.js";
import { recalculateWorkbook, recalculateWorkbookSteps } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10_000_000, outputBytes: 10_000_000, cells: 20_000, sheets: 10, operations: 100, workbookWork: 10_000_000 }
};
afterEach(() => vi.restoreAllMocks());

function workbook(count: number, stride = 1): Workbook {
  return { sheets: [{ id: "s", name: "Data", cells: Array.from({ length: count }, (_, row) => ({
    row: row * stride, column: 0, value: { kind: "number", value: row + 0.125 }
  })) }] };
}

it.each([undefined, true])("returns the admitted formula-free workbook with fullPrecision=%s", fullPrecision => {
  const raw = { ...workbook(4), ...(fullPrecision === undefined ? {} : { fullPrecision }) };
  const owned = snapshotWorkbook(raw, context.limits);
  expect(recalculateWorkbook(owned, context, true)).toBe(owned);
  const result = recalculateWorkbook(raw, context);
  expect(result).toEqual(raw);
  expect(result).not.toBe(raw);
  expect(Object.isFrozen(result.sheets[0]!.cells[0])).toBe(true);
});

it.each([1, 7])("preserves CSV and XLSX bytes for formula-free storage with stride %s", async stride => {
  const input = workbook(12, stride);
  const calculated = recalculateWorkbook(input, context, true);
  for (const write of [writePlainCsv, createXlsxWriter("2008")])
    expect(await write(calculated, [], context)).toEqual(await write(input, [], context));
});

it("retains empty groups, dependencies, cached values and detached sheet storage", () => {
  const sheet = workbook(2).sheets[0]!;
  const input = snapshotWorkbook({
    sheets: [{ ...sheet, formulaGroups: [], cells: [{ ...sheet.cells[0]!, cachedResult: { kind: "number", value: 9 } }] }],
    detachedSheets: [{ ...sheet, id: "detached", name: "Detached" }],
    dependencies: [{ dynamic: true,
      dependent: { sheet: "s", startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 },
      precedent: { sheet: "s", startRow: 0, endRow: 1, startColumn: 0, endColumn: 0 } }]
  }, context.limits);
  expect(recalculateWorkbook(input, context, true)).toBe(input);
});

it("still rounds formula-free numeric inputs when precision as displayed is enabled", () => {
  const input: Workbook = { fullPrecision: false, sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1 / 3 }, format: "0.00" }
  ] }] };
  expect(recalculateWorkbook(input, context).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 0.33 });
});

it("keeps callback evaluation and its work notifications", () => {
  const tick = vi.fn(), onEvaluate = vi.fn(), onCycle = vi.fn();
  const input = snapshotWorkbook(workbook(2), context.limits);
  const result = recalculateWorkbook(input, context, true, undefined,
    { target: { sheet: "s", row: 0, column: 0 }, tick, onCycle }, onEvaluate);
  expect(result).toEqual(input);
  expect(tick).toHaveBeenCalledTimes(6);
  expect(onEvaluate).not.toHaveBeenCalled();
  expect(onCycle).not.toHaveBeenCalled();
});

it.each([false, true])("retains cached cell formulas and honors force=%s", force => {
  const input: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula: "=1+2", value: { kind: "number", value: 9 }, cachedResult: { kind: "number", value: 9 } }
  ] }] };
  expect(recalculateWorkbook(input, context, force).sheets[0]!.cells[0]).toMatchObject({
    formula: "=1+2", value: { kind: "number", value: force ? 3 : 9 }
  });
});

it.each(["array", "shared"] as const)("expands a %s group even without stored formula cells", kind => {
  const input: Workbook = { sheets: [{ id: "s", name: "Data", cells: [], formulaGroups: [{
    id: "g", kind, expression: "=2", range: { startRow: 0, endRow: 1, startColumn: 0, endColumn: 0 }
  }] }] };
  expect(recalculateWorkbook(input, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([{ kind: "number", value: 2 }, { kind: "number", value: 2 }]);
  expect(recalculateWorkbook(input, context).sheets[0]!.cells).toEqual([]);
});

it.each([false, true])("does not evaluate detached formulas or groups (group=%s)", group => {
  const detached = group ? { cells: [], formulaGroups: [{ id: "g", kind: "array" as const, expression: "=2",
    range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 } }] }
    : { cells: [{ row: 0, column: 0, formula: "=2", formulaDirty: true, value: { kind: "blank" as const } }] };
  const input = snapshotWorkbook({ ...workbook(1), detachedSheets: [{ id: "d", name: "Detached", ...detached }] }, context.limits);
  const result = recalculateWorkbook(input, context, true);
  expect(result).toEqual(input);
  expect(result).not.toBe(input);
});

it("preserves abort polling and charges only active cells", () => {
  const signal = new AbortController().signal, poll = vi.spyOn(signal, "throwIfAborted");
  const input = { ...workbook(4), detachedSheets: [{ ...workbook(3).sheets[0]!, id: "d", name: "Detached" }] };
  recalculateWorkbook(input, { ...context, signal }, true);
  expect(poll).toHaveBeenCalledTimes(17);
});

it.each([[0, 0], [1, 0], [WORK_QUANTUM / 2, 1], [WORK_QUANTUM, 1], [WORK_QUANTUM + 1, 2]])("keeps cooperative yield points for %s cells", (count, expected) => {
  const steps = recalculateWorkbookSteps(workbook(count), context, true);
  let yields = 0;
  while (!steps.next().done) yields++;
  expect(yields).toBe(expected);
});

it("preserves validation errors, work limits, and pre-aborted cancellation", () => {
  expect(() => recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    ...workbook(1).sheets[0]!.cells, ...workbook(1).sheets[0]!.cells
  ] }] }, context)).toThrow("Duplicate cell address");
  expect(() => recalculateWorkbook(workbook(4), { ...context, limits: { ...context.limits, cells: 3 } })).toThrow("limit exceeded");
  expect(() => recalculateWorkbook(workbook(4), { ...context, limits: { ...context.limits, workbookWork: 11 } })).toThrow("work limit exceeded");
  expect(recalculateWorkbook(workbook(4), { ...context, limits: { ...context.limits, workbookWork: 12 } })).toEqual(workbook(4));
  const reason = new Error("cancel before calculation");
  expect(() => recalculateWorkbook(workbook(1), { ...context, signal: AbortSignal.abort(reason) })).toThrow(reason);
});

it("allows timer cancellation at the formula-free cooperative yield", async () => {
  const controller = new AbortController(), reason = new Error("cancel formula-free calculation");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(runCooperatively(recalculateWorkbookSteps(workbook(WORK_QUANTUM / 2),
      { ...context, signal: controller.signal }), controller.signal)).rejects.toBe(reason);
  } finally { clearTimeout(timer); }
});
