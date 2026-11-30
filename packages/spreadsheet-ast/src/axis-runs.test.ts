import { expect, it } from "vitest";
import { expandAxes, snapshotWorkbook, type AxisMetadata } from "./index.js";

const limits = { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 2, operations: 20, workbookNodes: 1000 };
const book = (rows: readonly AxisMetadata[]) => ({ sheets: [{ id: "s", name: "Data", size: { rows: 1048576, columns: 256 }, cells: [], rows }] });

it("owns a million repeated axes within a small metadata budget", () => {
  const source = book([{ index: 0, repetitions: 1048576, sizePoints: 18, hidden: true }]);
  expect(snapshotWorkbook(source, limits)).toEqual(source);
});

it.each([0, -1, 1.5, Infinity, NaN, 1048577])("rejects an invalid repeat count %s", repetitions => {
  expect(() => snapshotWorkbook(book([{ index: 0, repetitions }]), limits)).toThrow(Number.isFinite(repetitions) ? "Invalid axis repetitions" : "Nonfinite workbook number");
});

it.each([false, true])("rejects overlapping axis spans in either order (%s)", reverse => {
  const rows = [{ index: 4, repetitions: 10 }, { index: 10 }];
  expect(() => snapshotWorkbook(book(reverse ? rows.reverse() : rows), limits)).toThrow("Duplicate axis metadata");
});

it("expands only the requested portion and retains all axis metadata", () => {
  expect([...expandAxes([{ index: 0, repetitions: 1048576, sizePoints: 18, hidden: true }], 20, 23)])
    .toEqual([20, 21, 22].map(index => ({ index, sizePoints: 18, hidden: true })));
});
