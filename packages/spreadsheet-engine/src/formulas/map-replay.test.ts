import { expect, it, vi } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 100000, cells: 10000, sheets: 2, operations: 10000, workbookWork: 10000000 }
};

function workbook(rows: number, body: string, seed = 0): Workbook {
  return { sheets: [{ id: "s", name: "S", cells: Array.from({ length: rows * 4 }, (_, row) => ({
    row, column: 5, value: { kind: "number", value: seed + row }
  })), formulaGroups: [{ id: "array", kind: "array",
    expression: `=MAP(SEQUENCE(${rows},4),SEQUENCE(${rows},4),LAMBDA(x,y,${body}))`,
    range: { startRow: 0, startColumn: 0, endRow: rows - 1, endColumn: 3 }
  }] }] };
}

it.each(["x+y+$F$1", 'x+y+INDIRECT("F"&x)'])("bounds work linearly across repeated and distinct cell reads: %s", body => {
  const counts: number[] = [];
  for (const rows of [64, 256]) {
    const input = workbook(rows, body);
    const target = Array.from({ length: rows * 4 }, (_, i) => ({ sheet: "s", row: Math.floor(i / 4), column: i % 4 }));
    let work = 0;
    const result = recalculateWorkbook(input, context, true, undefined, { target, tick() { work++; } });
    for (const cell of result.sheets[0]!.cells.filter(cell => cell.formulaGroup)) {
      const x = cell.row * 4 + cell.column + 1;
      expect(cell.value).toEqual({ kind: "number", value: 2 * x + (body.includes("INDIRECT") ? x - 1 : 0) });
    }
    // Count actual evaluation work: a parser-only cache still replays the prefix.
    expect(work).toBeLessThan(rows * 4 * 100);
    counts.push(work);
  }
  expect(counts[1]!).toBeLessThan(counts[0]! * 4.1);
});

it("retains volatile results, matching input shapes and live formulas after reference mutation", () => {
  const next = vi.fn(() => 0.5);
  let input = workbook(4, "x+y+RAND()+$F$1");
  for (const seed of [0, 7]) {
    input = { ...input, sheets: input.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 0 && cell.column === 5 ? { ...cell, value: { kind: "number", value: seed } } : cell) })) };
    const result = recalculateWorkbook(input, { ...context, random: { next } }, true);
    expect(result.sheets[0]!.formulaGroups).toEqual(input.sheets[0]!.formulaGroups);
    for (const cell of result.sheets[0]!.cells.filter(cell => cell.formulaGroup)) {
      expect(cell.value).toEqual({ kind: "number", value: 2 * (cell.row * 4 + cell.column + 1) + 0.5 + seed });
      expect(cell.formula).toBe(input.sheets[0]!.formulaGroups![0]!.expression);
    }
    input = result;
  }
  expect(next).toHaveBeenCalledTimes(32);
});

it.each([
  ["$F$1", [0, 0, 0, 0]],
  ["$G$1", [0, 0, 0, 0]],
  ["$F$1:$F$2", ["#CALC!", "#CALC!", "#CALC!", "#CALC!"]],
  ["1/(x-1)+$F$1", ["#DIV/0!", 1, 0.5, 1 / 3]],
  ["SUM(MAP({1,2},LAMBDA(z,x+y+z+$F$1)))", [7, 11, 15, 19]]
] as const)("resumes scalar reads and retains per-position result semantics: %s", (body, expected) => {
  const result = recalculateWorkbook(workbook(1, body), context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value))
    .toEqual(expected.map(value => ({ kind: typeof value === "string" ? "error" : "number", value })));
});

it("refreshes circular seeds on each MAP iteration", () => {
  const input: Workbook = { iteration: { enabled: true, maximum: 100, tolerance: 1e-10 }, sheets: [{
    id: "s", name: "S", cells: [{ row: 0, column: 0, value: { kind: "number", value: 0 },
      formula: "=SUM(MAP({1,2},LAMBDA(x,A1/4+1)))" }]
  }] };
  expect(recalculateWorkbook(input, context, true).sheets[0]!.cells[0]!.value)
    .toMatchObject({ kind: "number", value: expect.closeTo(4, 9) });
});

it("keeps evaluating later positions after a nested-array result", () => {
  const next = vi.fn(() => 0.5);
  const result = recalculateWorkbook(workbook(1, "$F$1:$F$2+RAND()"), { ...context, random: { next } }, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value))
    .toEqual(Array.from({ length: 4 }, () => ({ kind: "error", value: "#CALC!" })));
  expect(next).toHaveBeenCalledTimes(4);
});

it("uses each TABLE substitution inside MAP and restores its inputs", () => {
  const input: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "blank" }, formula: "=SUM(MAP({1,2},LAMBDA(x,x*D1+E1)))" },
    { row: 0, column: 1, value: { kind: "number", value: 2 } },
    { row: 0, column: 2, value: { kind: "number", value: 4 } },
    { row: 1, column: 0, value: { kind: "number", value: 3 } },
    { row: 0, column: 3, value: { kind: "number", value: 10 } },
    { row: 0, column: 4, value: { kind: "number", value: 20 } }
  ], formulaGroups: [{ id: "table", kind: "array", expression: "=TABLE(D1,E1)",
    range: { startRow: 1, endRow: 1, startColumn: 1, endColumn: 2 } }] }] };
  const result = recalculateWorkbook(input, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value))
    .toEqual([12, 18].map(value => ({ kind: "number", value })));
  expect(result.sheets[0]!.cells.slice(4, 6)).toEqual(input.sheets[0]!.cells.slice(4, 6));
});

it("traverses MAP dependency chains without recursion and retains explicit depth limits", () => {
  const input: Workbook = { sheets: [{ id: "s", name: "S", cells: Array.from({ length: 1000 }, (_, row) => ({
    row, column: 0, value: { kind: "blank" },
    formula: row === 999 ? "=1" : `=MAP(1,LAMBDA(x,A${row + 2}+x))`
  })) }] };
  const result = recalculateWorkbook(input, context, true);
  expect(result.sheets[0]!.cells.every(cell => cell.value.kind === "number" && cell.value.value === 1000 - cell.row)).toBe(true);
  expect(() => recalculateWorkbook(input, { ...context, limits: { ...context.limits, formulaDependencyDepth: 128 } }, true))
    .toThrow("formula dependency depth limit exceeded");
});
