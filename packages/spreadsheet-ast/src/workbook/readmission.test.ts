import { afterEach, expect, it, vi } from "vitest";
import { snapshotRecords, snapshotWorkbook } from "../model.js";
import type { Workbook } from "../index.js";

const limits = { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 3, operations: 20 };
const numeric = (): Workbook => ({ sheets: [{ id: "s", name: "Data", cells: [
  { row: 0, column: 0, value: { kind: "number", value: 7 } }
] }] });

afterEach(() => vi.restoreAllMocks());

it("readmits an owned workbook without revisiting its cells", () => {
  const owned = snapshotWorkbook(numeric(), limits);
  const hasOwn = vi.spyOn(Object, "hasOwn");
  const work = vi.fn();
  expect(snapshotWorkbook(owned, limits, work)).toBe(owned);
  expect(hasOwn.mock.calls.filter(([record]) => record === owned.sheets[0]!.cells[0])).toEqual([]);
  expect(work).not.toHaveBeenCalled();
});

it.each(["cells", "sheets", "workbookNodes", "workbookTextBytes", "workbookDepth"] as const)(
  "still applies tighter %s limits to an owned workbook", key => {
    const owned = snapshotWorkbook(numeric(), limits);
    expect(() => snapshotWorkbook(owned, { ...limits, [key]: 0 })).toThrow("limit exceeded");
    expect(snapshotWorkbook(owned, limits)).toBe(owned);
  }
);

it("rechecks derived budgets and invalid limits", () => {
  const owned = snapshotWorkbook({ ...numeric(), properties: { title: "x".repeat(600) } }, limits);
  expect(() => snapshotWorkbook(owned, { ...limits, workbookWork: -1 })).toThrow("Invalid workbook limits");
  expect(() => snapshotWorkbook(owned, { ...limits, inputBytes: 0, cells: 1, sheets: 1, operations: 0 })).toThrow("text limit exceeded");
});

it("keeps work charges and callback cancellation on every admission", () => {
  const raw: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "byte-string", value: "ff8061" } }
  ], rows: [{ index: 0 }], merges: [
    { startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 },
    { startRow: 2, endRow: 2, startColumn: 0, endColumn: 0 }
  ] }] };
  const first: number[] = [];
  const owned = snapshotWorkbook(raw, limits, amount => first.push(amount));
  expect(first.length).toBeGreaterThan(0);
  const repeated: number[] = [];
  expect(snapshotWorkbook(owned, limits, amount => repeated.push(amount))).toBe(owned);
  expect(repeated).toEqual(first);
  const work = first.reduce((sum, amount) => sum + amount, 0);
  expect(snapshotWorkbook(owned, { ...limits, workbookWork: work })).toBe(owned);
  expect(() => snapshotWorkbook(owned, { ...limits, workbookWork: work - 1 })).toThrow("work limit exceeded");
  const stopped: number[] = [];
  expect(() => snapshotWorkbook(owned, { ...limits, workbookWork: 2 }, amount => stopped.push(amount)))
    .toThrow("work limit exceeded");
  expect(stopped).toEqual(first.slice(0, 2));
  const cancelled = new Error("cancelled");
  expect(() => snapshotWorkbook(owned, limits, () => { throw cancelled; })).toThrow(cancelled);
  const records = snapshotRecords(raw, limits);
  expect(() => snapshotWorkbook(records, limits, () => { throw cancelled; })).toThrow(cancelled);
  expect(snapshotWorkbook(records, limits)).toEqual(owned);
});

it("does not trust mutable inputs, caller freezing, or generic record ownership", () => {
  const raw = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "number" as const, value: 7 } }
  ] }] };
  const first = snapshotWorkbook(Object.freeze(raw), limits);
  raw.sheets[0]!.cells[0]!.value.value = 9;
  expect(snapshotWorkbook(raw, limits).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 9 });
  expect(first.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 7 });
  raw.sheets[0]!.cells.push(raw.sheets[0]!.cells[0]!);
  const records = snapshotRecords(raw, limits);
  for (let i = 0; i < 2; i++) expect(() => snapshotWorkbook(records, limits)).toThrow("Duplicate cell address");
  let reads = 0;
  expect(() => snapshotWorkbook(Object.freeze({ get sheets() { reads++; return first.sheets; } }), limits)).toThrow("accessor");
  expect(reads).toBe(0);
  expect(() => snapshotWorkbook(Object.assign(Object.create({ inherited: true }), first), limits)).toThrow("prototype");
});

it.each([
  { names: [{ name: "x", expression: "1" }, { name: "x", expression: "2" }] },
  { dependencies: [{ dependent: { sheet: "missing", startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 },
    precedent: { sheet: "s", startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 } }] }
])("validates relationships on a new root sharing owned sheets", fields => {
  const owned = snapshotWorkbook(numeric(), limits);
  expect(() => snapshotWorkbook({ ...owned, ...fields }, limits)).toThrow();
});

it("counts detached sheets and their cells on every admission", () => {
  const raw = numeric();
  const owned = snapshotWorkbook({ ...raw, detachedSheets: [{ ...raw.sheets[0]!, id: "detached" }] }, limits);
  expect(() => snapshotWorkbook(owned, { ...limits, sheets: 1 })).toThrow("storage limit exceeded");
  expect(() => snapshotWorkbook(owned, { ...limits, cells: 1 })).toThrow("storage limit exceeded");
  expect(snapshotWorkbook(owned, { ...limits, sheets: 2, cells: 2 })).toBe(owned);
});

it("normalizes negative zero before reusing a workbook", () => {
  const raw: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "number", value: -0 }, cachedResult: { kind: "number", value: -0 } }
  ] }] };
  const first = snapshotWorkbook(raw, limits);
  const second = snapshotWorkbook(first, limits);
  expect(second.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 0 });
  expect(second.sheets[0]!.cells[0]!.cachedResult).toEqual({ kind: "number", value: 0 });
  expect(Object.isFrozen(second.sheets[0]!.cells[0]!.value)).toBe(true);
  expect(snapshotWorkbook(second, limits)).toBe(second);
});
