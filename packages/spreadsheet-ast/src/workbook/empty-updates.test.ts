import { expect, it } from "vitest";
import { snapshotWorkbook, updateWorkbook, type CellUpdate, type Workbook } from "../index.js";
import { snapshotRecords } from "../model.js";

const limits = { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 3, operations: 20 };
const numeric = () => ({ sheets: [{ id: "s", name: "Data", cells: [
  { row: 0, column: 0, value: { kind: "number" as const, value: 7 } }
] }] });

it("reuses an owned large workbook for repeated empty updates", () => {
  const largeLimits = { ...limits, cells: 20000, operations: 0 };
  const owned = snapshotWorkbook({ sheets: [{ id: "s", name: "Data", cells:
    Array.from({ length: largeLimits.cells }, (_, row) => ({ row, column: 0, value: { kind: "number", value: row } }))
  }] }, largeLimits);
  for (let i = 0; i < 3; i++) {
    expect(updateWorkbook(owned, [], largeLimits) === owned).toBe(true);
  }
});

it.each([false, true])("owns mutable nested input even when the caller freezes the root: %s", frozen => {
  const source = numeric();
  if (frozen) Object.freeze(source);
  const result = updateWorkbook(source, [], limits);
  expect(result).not.toBe(source);
  expect(result).toEqual(source);
  for (const value of [result, result.sheets, result.sheets[0], result.sheets[0]!.cells,
    result.sheets[0]!.cells[0], result.sheets[0]!.cells[0]!.value]) {
    expect(Object.isFrozen(value)).toBe(true);
  }
  source.sheets[0]!.cells[0]!.value.value = 9;
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 7 });
  expect(updateWorkbook(result, [], limits) === result).toBe(true);
});

it("validates invalid workbooks even when their records are already owned", () => {
  const invalid = numeric();
  invalid.sheets[0]!.cells.push(invalid.sheets[0]!.cells[0]!);
  for (const source of [invalid, snapshotRecords(invalid, limits)]) {
    expect(() => updateWorkbook(source, [], limits)).toThrow("Duplicate cell address");
  }
  let reads = 0;
  expect(() => updateWorkbook({ get sheets() { reads++; return []; } }, [], limits)).toThrow("accessor");
  expect(reads).toBe(0);
});

it("validates empty update arrays before reusing a workbook", () => {
  const owned = snapshotWorkbook(numeric(), limits);
  expect(() => updateWorkbook(owned, { length: 0 } as unknown as CellUpdate[], limits))
    .toThrow("Invalid workbook array");
  expect(() => updateWorkbook(owned, Object.defineProperty([], "extra", { value: 1 }), limits))
    .toThrow("array");
  expect(() => updateWorkbook(owned, [], { ...limits, operations: -1 }))
    .toThrow("Invalid workbook limits");
});

it.each(["cells", "sheets", "workbookNodes", "workbookTextBytes", "workbookDepth", "workbookWork"] as const)(
  "rechecks %s budgets on fresh inputs and repeated empty updates", key => {
    const source: Workbook = { ...numeric(), detachedSheets: [{ id: "d", name: "Detached", cells: [
      { row: 0, column: 0, value: { kind: "byte-string", value: "ff8061" } }
    ] }] };
    const owned = snapshotWorkbook(source, limits);
    for (const book of [source, owned]) {
      expect(() => updateWorkbook(book, [], { ...limits, [key]: key === "cells" || key === "sheets" ? 1 : 0 }))
        .toThrow("limit exceeded");
    }
    expect(updateWorkbook(owned, [], limits) === owned).toBe(true);
  }
);

it("still replaces and appends cells for nonempty updates", () => {
  const owned = snapshotWorkbook(numeric(), limits);
  const updates: CellUpdate[] = [
    { sheet: "s", row: 0, column: 0, value: { kind: "number", value: 9 } },
    { sheet: "s", row: 1, column: 0, value: { kind: "string", value: "new" } }
  ];
  const edited = updateWorkbook(owned, updates, limits);
  expect(edited).not.toBe(owned);
  expect(edited.sheets[0]!.cells.map(cell => cell.value)).toEqual(updates.map(cell => cell.value));
  expect(owned).toEqual(numeric());
  expect(Object.isFrozen(edited.sheets[0]!.cells)).toBe(true);
  expect(() => updateWorkbook(owned, updates, { ...limits, operations: 0 })).toThrow("operations limit exceeded");
});
