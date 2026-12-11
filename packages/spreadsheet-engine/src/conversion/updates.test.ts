import { afterEach, expect, it, vi } from "vitest";
import * as ast from "@poe-code/spreadsheet-ast";
import * as dependencies from "../formulas/dependencies.js";
import { defaultSsconvertLimits } from "../engine.js";
import { applyConversionUpdates } from "./updates.js";
import type { CapabilityContext } from "../contracts.js";

vi.mock("@poe-code/spreadsheet-ast", { spy: true });

const context = (): CapabilityContext => ({ signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} });
const book = (rows: number): ast.Workbook => ({ sheets: [{ id: "s", name: "Sheet1", cells: Array.from({ length: rows * 16 }, (_, index) => ({
  row: Math.floor(index / 16), column: index % 16, value: { kind: "number", value: index + 1 }
})) }] });
const expressions = (rows: number) => ["T2=0.93", ...Array.from({ length: rows }, (_, index) =>
  [`Q${index + 2}==J${index + 2}*$T$2`, `R${index + 2}==L${index + 2}*$T$2`]).flat()];
afterEach(() => vi.restoreAllMocks());

it("does not validate the whole workbook again for every bounded formula edit", async () => {
  const snapshots = vi.spyOn(ast, "snapshotWorkbook");
  const graphs = vi.spyOn(dependencies, "buildDependencyGraph");
  const supplied = context();
  const run = (rows: number) => applyConversionUpdates(book(20), { input: { kind: "resource", uri: "/input.xlsx" },
    updateExpressions: expressions(rows) }, { codecs: [], environment: supplied.environment }, supplied, () => {});
  await run(1);
  const baseline = snapshots.mock.calls.length;
  const baselineGraphs = graphs.mock.calls.length;
  snapshots.mockClear();
  graphs.mockClear();
  await run(10);
  expect(snapshots.mock.calls.length).toBeLessThanOrEqual(baseline + 1);
  expect(graphs.mock.calls.length).toBe(baselineGraphs);
});

it("keeps 200 live conversion formulas and their calculated values in a 700-row workbook", async () => {
  const supplied = context(), original = book(701);
  const result = await applyConversionUpdates(original, { input: { kind: "resource", uri: "/input.xlsx" },
    updateExpressions: expressions(100) }, { codecs: [], environment: supplied.environment }, supplied, () => {});
  const cells = result.sheets[0]!.cells;
  for (let row = 1; row <= 100; row++) for (const [column, sourceColumn, sourceLetter] of [[16, 9, "J"], [17, 11, "L"]] as const) {
    expect(cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
      formula: `=${sourceLetter}${row + 1}*$T$2`, formulaDirty: false,
      value: { kind: "number", value: (row * 16 + sourceColumn + 1) * 0.93 }
    });
  }
  expect(original.sheets[0]!.cells).toHaveLength(701 * 16);
});

it("observes timer cancellation between edit batches before recalculating", async () => {
  const controller = new AbortController(), reason = new Error("cancel edits");
  const supplied = { ...context(), signal: controller.signal };
  const recalculate = vi.fn(async (value: ast.Workbook) => value);
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(applyConversionUpdates(book(20), { input: { kind: "resource", uri: "/input.xlsx" },
      updateExpressions: expressions(100) }, { codecs: [], environment: supplied.environment, formulas: { recalculate } }, supplied, () => {})).rejects.toBe(reason);
    expect(recalculate).not.toHaveBeenCalled();
  } finally { clearTimeout(timer); }
});

it("applies overlapping edits in order and invalidates transitive dependents in manual mode", async () => {
  const supplied = context();
  const original: ast.Workbook = { calculationMode: "manual", sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1 } },
    { row: 0, column: 1, formula: "=A1*2", value: { kind: "number", value: 2 } },
    { row: 0, column: 2, formula: "=B1*2", value: { kind: "number", value: 4 } }
  ] }] };
  const result = await applyConversionUpdates(original, { input: { kind: "resource", uri: "/input.xlsx" },
    updateExpressions: ["A1=3", "A1=5"] }, { codecs: [], environment: supplied.environment }, supplied, () => {});
  expect(result.sheets[0]!.cells).toMatchObject([
    { value: { kind: "number", value: 5 } },
    { formula: "=A1*2", formulaDirty: true, value: { kind: "number", value: 2 } },
    { formula: "=B1*2", formulaDirty: true, value: { kind: "number", value: 4 } }
  ]);
});

it("still enforces cell admission during a batch", async () => {
  const supplied = { ...context(), limits: { ...defaultSsconvertLimits, cells: 320 } };
  await expect(applyConversionUpdates(book(20), { input: { kind: "resource", uri: "/input.xlsx" },
    updateExpressions: expressions(1) }, { codecs: [], environment: supplied.environment }, supplied, () => {})).rejects.toMatchObject({ code: "resource-limit" });
});

it("continues to admit each custom text capability result before its next invocation", async () => {
  const supplied = context();
  const setText = vi.fn(async (value: ast.Workbook, range: ast.CellRange, text: string) => {
    expect(Object.isFrozen(value)).toBe(true);
    return { ...value, sheets: value.sheets.map(sheet => ({ ...sheet, cells: [
      { row: range.startRow, column: range.startColumn, value: { kind: "string" as const, value: text } }
    ] })) };
  });
  const result = await applyConversionUpdates(book(1), { input: { kind: "resource", uri: "/input.xlsx" },
    updateExpressions: ["A1=first", "B1=second"] }, { codecs: [], environment: supplied.environment, cellText: { setText } }, supplied, () => {});
  expect(setText).toHaveBeenCalledTimes(2);
  expect(result.sheets[0]!.cells[0]).toMatchObject({ column: 1, value: { kind: "string", value: "second" } });
});
