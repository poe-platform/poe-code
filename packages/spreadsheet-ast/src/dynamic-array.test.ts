import { expect, it } from "vitest";
import { snapshotWorkbook } from "./model.js";

const limits = { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000 };
const group = { id: "a", kind: "array" as const, expression: "=MAKEARRAY(1,2,LAMBDA(r,c,c))",
  range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 } };

it("retains dynamic array ownership in workbook snapshots", () => {
  const book = { sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{ ...group, dynamic: true }] }] };
  expect(snapshotWorkbook(book, limits).sheets[0]!.formulaGroups![0]).toEqual({ ...group, dynamic: true });
});

it.each(["true", 1, null])("rejects invalid dynamic array markers: %s", dynamic => {
  expect(() => snapshotWorkbook({ sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{ ...group, dynamic: dynamic as unknown as boolean }] }] }, limits))
    .toThrow("Invalid dynamic array");
});

it("rejects dynamic shared formulas", () => {
  expect(() => snapshotWorkbook({ sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{ ...group, kind: "shared", dynamic: true }] }] }, limits))
    .toThrow("Invalid dynamic array");
});
