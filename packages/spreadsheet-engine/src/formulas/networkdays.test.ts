import { describe, expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 100, workbookWork: 100000 },
  own() {}
};

describe.each(["1900", "1904"] as const)("NETWORKDAYS calendar dates in %s workbooks", dateSystem => {
  it.each([
    // Excel's cached results for the first three cases are 1, 2, 1.
    [45658.0000001, 45658.9999999, undefined, 1],
    [45658.9999999, 45659.0000001, undefined, 2],
    [45658.9999999, 45658, undefined, 1],
    [45659.0000001, 45658.9999999, undefined, -2],
    [45658.9999999, 45659, undefined, 2],
    [45659, 45659.0000001, undefined, 1],
    // Friday/Saturday and Sunday/Monday boundaries, including reverse order.
    [45660.9999999, 45661.0000001, undefined, 1],
    [45661.0000001, 45660.9999999, undefined, -1],
    [45662.9999999, 45663.0000001, undefined, 1],
    [45662.9999999, 45662, undefined, 0],
    [45658.9999999, 45659.0000001, 45658.9999999, 1],
    [45659.0000001, 45658.9999999, 45658.9999999, -1],
    [45658.9999999, 45658, 45658, 0],
    [45660.9999999, 45663.0000001, 45661, 2]
  ] as const)("counts %s to %s with holiday %s as %s", (start, end, holiday, expected) => {
    const offset = dateSystem === "1904" ? 1462 : 0;
    const cells: Cell[] = [
      { row: 0, column: 0, value: { kind: "number", value: start - offset } },
      { row: 0, column: 1, value: { kind: "number", value: end - offset } },
      { row: 0, column: 2, formula: `=NETWORKDAYS(A1,B1${holiday === undefined ? "" : ",E1"})`, value: { kind: "blank" } },
      { row: 0, column: 3, formula: `=NETWORKDAYS.INTL(A1,B1${holiday === undefined ? "" : ",1,E1"})`, value: { kind: "blank" } },
      ...(holiday === undefined ? [] : [{ row: 0, column: 4, value: { kind: "number" as const, value: holiday - offset } }])
    ];
    const output = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Checks", cells }] }, context, true);
    expect(output.sheets[0]!.cells).toEqual(cells.map(cell => cell.formula
      ? { ...cell, value: { kind: "number", value: expected }, cachedResult: { kind: "number", value: expected }, formulaDirty: false }
      : cell));
  });
});

it.each([
  ["=WORKDAY(45658.9999999,0)", 45659],
  ["=WORKDAY.INTL(45658.9999999,0)", 45658],
  ["=DAY(45658.9999999)", 1]
] as const)("preserves per-function fractional-day handling for %s", (formula, value) => {
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(output.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value });
});

it("preserves cancellation during NETWORKDAYS recalculation", () => {
  const controller = new AbortController(), reason = new Error("cancel networkdays");
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: "=NETWORKDAYS(45658.9999999,45659.0000001)", value: { kind: "blank" } }
  ] }] };
  expect(() => recalculateWorkbook(book, { ...context, signal: controller.signal }, true, undefined, undefined,
    () => controller.abort(reason))).toThrow(reason);
});
