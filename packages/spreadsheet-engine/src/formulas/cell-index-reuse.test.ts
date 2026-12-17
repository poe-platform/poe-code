import { expect, it, vi } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

it("indexes unchanged cells only once during formula recalculation", () => {
  const input: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 97, column: 7, value: { kind: "number", value: 19 } },
    { row: 0, column: 0, formula: "=H98+1", formulaDirty: true, value: { kind: "blank" } }
  ] }] };
  const set = Map.prototype.set;
  let indexed = 0;
  const spy = vi.spyOn(Map.prototype, "set").mockImplementation(function (this: Map<unknown, unknown>, key, value) {
    if (key === "97:7" && value?.row === 97 && value?.column === 7) indexed++;
    return set.call(this, key, value);
  });
  let output: Workbook;
  try { output = recalculateWorkbook(input, context); } finally { spy.mockRestore(); }
  expect(output.sheets[0]!.cells[1]!.value).toEqual({ kind: "number", value: 20 });
  expect(indexed).toBe(1);
});

it.each(["shared", "array"] as const)("preserves sparse input order and metadata when a %s group inserts earlier coordinates", kind => {
  const retained: Cell = { row: 8, column: 4, value: { kind: "number", value: 123.456 }, format: "0.00", displayedText: "123.46" };
  const clean: Cell = { row: 5, column: 0, formula: "=1/0", value: { kind: "error", value: "#DIV/0!" },
    cachedResult: { kind: "error", value: "#DIV/0!" }, formulaDirty: false, format: "General", displayedText: "#DIV/0!" };
  const input: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [retained, clean,
    { row: 1, column: 0, formulaGroup: "g", formulaDirty: true, value: { kind: "blank" }, format: "0.0" }
  ], formulaGroups: [{ id: "g", kind, expression: "=7", range: { startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 } }] }] };
  const output = recalculateWorkbook(input, context).sheets[0]!.cells;
  expect(output.map(cell => [cell.row, cell.column])).toEqual([[8, 4], [5, 0], [1, 0], [0, 0], [2, 0]]);
  expect(output.slice(0, 2)).toEqual([retained, clean]);
  expect(output.slice(2).map(cell => cell.value)).toEqual(Array(3).fill({ kind: "number", value: 7 }));
  expect(output[2]!.format).toBe("0.0");
  expect(input.sheets[0]!.cells).toHaveLength(3);
});

it.each([false, true])("retains original formatting when a dynamic spill grows and shrinks (blocked: %s)", blocked => {
  const input: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 7, column: 5, value: { kind: "string", value: "untouched" }, displayedText: "untouched" },
    { row: 2, column: 0, value: { kind: "number", value: 99 }, formulaGroup: "g", format: "0.00", displayedText: "99.00" },
    { row: 0, column: 0, value: { kind: "blank" }, formulaGroup: "g", formulaDirty: true, format: "0.0" },
    { row: 0, column: 1, value: blocked ? { kind: "string", value: "blocker" } : { kind: "blank" }, format: "0.000" }
  ], formulaGroups: [{ id: "g", kind: "array", dynamic: true, expression: "={1,2}",
    range: { startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 } }] }] };
  const cells = recalculateWorkbook(input, context).sheets[0]!.cells;
  expect(cells.slice(0, 4).map(cell => [cell.row, cell.column])).toEqual([[7, 5], [2, 0], [0, 0], [0, 1]]);
  expect(cells[0]).toEqual(input.sheets[0]!.cells[0]);
  expect(cells[1]).toEqual({ row: 2, column: 0, value: { kind: "blank" }, format: "0.00", arrayStringLiterals: false });
  expect(cells[2]!.value).toEqual(blocked ? { kind: "error", value: "#SPILL!" } : { kind: "number", value: 1 });
  expect(cells[2]!.format).toBe("0.0");
  expect(cells[3]!.value).toEqual(blocked ? { kind: "string", value: "blocker" } : { kind: "number", value: 2 });
  expect(cells[3]!.format).toBe("0.000");
});

it("indexes detached sheets without changing their stored records", () => {
  const input: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: "=Detached!C5+1", formulaDirty: true, value: { kind: "blank" } }
  ] }], detachedSheets: [{ id: "d", name: "Detached", cells: [
    { row: 4, column: 2, value: { kind: "number", value: 7 }, format: "0.00", displayedText: "7.00" }
  ] }] };
  const output = recalculateWorkbook(input, context);
  expect(output.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 8 });
  expect(output.detachedSheets).toEqual(input.detachedSheets);
});
