import {expect, it} from "vitest";
import {printSharedBorders} from "./shared-borders.js";
import type {CellPrintBorder} from "./cell-style.js";

const area = {startRow: 0, endRow: 1, startColumn: 0, endColumn: 1};
const options = {borders: (): readonly CellPrintBorder[] => [],
  row: (index: number) => ({start: index * 20, size: 20}),
  column: (index: number) => ({start: index * 40, size: 40}),
  hiddenRows: new Set<number>(), hiddenColumns: new Set<number>(), merges: [], spans: new Map()};
const tick = () => {};

it("prints empty cell edges only when gridlines are requested", () => {
  expect(printSharedBorders(area, options, tick)).toEqual([]);
  expect(printSharedBorders(area, {...options, grid: () => true}, tick)).toHaveLength(12);
});

it("keeps explicit borders ahead of gridlines and suppresses gridlines at fills", () => {
  const border: CellPrintBorder = {side: "Left", style: 3, color: [1, 0, 0], alpha: 1};
  const lines = printSharedBorders(area, {...options, grid: (_, column) => column !== 0,
    borders: (row, column) => row === 0 && column === 1 ? [border] : []}, tick);
  expect(lines.filter(line => line.border === border)).toHaveLength(1);
  expect(lines.filter(line => line.border !== border)).toHaveLength(5);
});

it("omits internal grid edges of merges and overflowing text", () => {
  const merged = printSharedBorders(area, {...options, grid: () => true, merges: [area]}, tick);
  expect(merged).toHaveLength(8);
  const spans = new Map([[0, [{left: 0, right: 80}]]]);
  expect(printSharedBorders(area, {...options, grid: () => true, spans}, tick)).toHaveLength(11);
});

it("skips hidden axes without allocating grid edges for them", () => {
  const lines = printSharedBorders(area, {...options, grid: () => true,
    hiddenRows: new Set([0]), hiddenColumns: new Set([0]),
    row: index => ({start: 0, size: index === 0 ? 0 : 20}),
    column: index => ({start: 0, size: index === 0 ? 0 : 40})}, tick);
  expect(lines).toHaveLength(4);
});

it.each(["Bottom", "Right"] as const)("does not import next-page %s borders when a label overflows the final printed column", side => {
  const border: CellPrintBorder = {side, style: 1, color: [0, 0, 0], alpha: 1};
  const bordered = {...options, borders: () => [border]};
  const expected = printSharedBorders(area, bordered, tick);
  const spans = new Map([[0, [{left: 40, right: 160}]]]);
  expect(printSharedBorders(area, {...bordered, spans}, tick)).toEqual(expected);
});
