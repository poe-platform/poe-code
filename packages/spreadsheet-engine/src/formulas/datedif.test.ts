import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ["d", 397], ["m", 13], ["y", 1], ["md", 1], ["ym", 1], ["yd", 32]
] as const)("accepts every casing of DATEDIF unit %s in literals and references", (unit, expected) => {
  const variants = [...new Set([unit, unit.toUpperCase(), unit[0]!.toUpperCase() + unit.slice(1), unit[0] + unit.slice(1).toUpperCase()])];
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells:
    variants.flatMap((value, row) => [
      { row, column: 0, value: { kind: "string" as const, value } },
      { row, column: 1, formula: `=DATEDIF(DATE(2025,1,1),DATE(2026,2,2),"${value}")`, value: { kind: "blank" as const } },
      { row, column: 2, formula: `=DATEDIF(DATE(2025,1,1),DATE(2026,2,2),A${row + 1})`, value: { kind: "blank" as const } }
    ])
  }] }, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(variants.flatMap(() => [{ kind: "number", value: expected }, { kind: "number", value: expected }]));
});

it.each([
  ['""', "#VALUE!"], ['"days"', "#VALUE!"], ['"DM"', "#VALUE!"], ['" D"', "#VALUE!"], ['"D "', "#VALUE!"],
  ["1", "#VALUE!"], ["TRUE", "#VALUE!"], ["1/0", "#DIV/0!"], ["NA()", "#N/A"]
])("preserves invalid-unit and error handling for DATEDIF unit %s", (unit, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${unit}`, value: { kind: "blank" } },
    { row: 0, column: 1, formula: `=DATEDIF(DATE(2025,1,1),DATE(2026,2,2),${unit})`, value: { kind: "blank" } },
    { row: 0, column: 2, formula: "=DATEDIF(DATE(2025,1,1),DATE(2026,2,2),A1)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.slice(1).map(cell => cell.value))
    .toEqual([{ kind: "error", value: expected }, { kind: "error", value: expected }]);
});

it.each([
  ['DATEDIF(DATE(2026,2,2),DATE(2025,1,1),"D")', "#NUM!"],
  ['DATEDIF("invalid",DATE(2026,2,2),"D")', "#VALUE!"],
  ['DATEDIF(NA(),DATE(2026,2,2),"D")', "#N/A"],
  ['DATEDIF(DATE(2025,1,1),1/0,"D")', "#DIV/0!"]
])("preserves date validation for %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: expected });
});
