import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  clock: { now: () => 0 }, own() {}
};
it.each([false, true, undefined])("uses displayed precision only when enabled: %s", fullPrecision => {
  const book = recalculateWorkbook({ ...(fullPrecision === undefined ? {} : { fullPrecision }), sheets: [{ id: "s", name: "Pricing", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1 } },
    { row: 1, column: 0, value: { kind: "number", value: 3 } },
    { row: 2, column: 0, formula: "=A1/A2", format: "0.00", value: { kind: "blank" } },
    { row: 3, column: 0, formula: "=A3*10000", format: "0.00", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[2]!.value).toMatchObject({ kind: "number", value: fullPrecision === false ? .33 : 1 / 3 });
  expect(book.sheets[0]!.cells[3]!.value).toMatchObject({ kind: "number", value: fullPrecision === false ? 3300 : (1 / 3) * 10000 });
});

it.each([
  ["0.00", 1 / 3, .33],
  ["0.00%", 1 / 3, .3333],
  ['"USD "#,##0.00;[Red](0.00)', -1.235, -1.24],
  ["0.0,", 12345, 12300],
  ["0.00E+00", 12345, 12300],
  ["General", 1 / 3, 1 / 3],
  ['0.00"0%"', 1 / 3, .33],
  ["[>=1]0.0;0.000", .12345, .123],
] as const)("rounds numeric inputs and dependencies using %s", (format, value, expected) => {
  const book = recalculateWorkbook({ fullPrecision: false, sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, format, value: { kind: "number", value } },
    { row: 0, column: 1, formula: "=A1*10000", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toMatchObject({ value: expected });
  expect(book.sheets[0]!.cells[1]!.value).toMatchObject({ value: expected * 10000 });
});
