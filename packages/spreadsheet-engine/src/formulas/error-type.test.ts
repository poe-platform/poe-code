import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

function calculate(value: CellValue) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value },
    { row: 0, column: 1, formula: "=ERROR.TYPE(A1)", value: { kind: "number", value: 999 } }
  ] }] }, context, true).sheets[0]!.cells[1]!.value;
}

it.each([
  ["#NULL!", 1], ["#DIV/0!", 2], ["#VALUE!", 3], ["#REF!", 4], ["#NAME?", 5],
  ["#NUM!", 6], ["#N/A", 7], ["#GETTING_DATA", 8], ["#SPILL!", 9], ["#CONNECT!", 10],
  ["#BLOCKED!", 11], ["#UNKNOWN!", 12], ["#FIELD!", 13], ["#CALC!", 14]
] as const)("classifies the literal error %s as %s", (value, code) => {
  expect(calculate({ kind: "error", value })).toEqual({ kind: "number", value: code });
});

it.each<CellValue>([
  { kind: "error", value: "unknown error" }, { kind: "string", value: "#CALC!" },
  { kind: "number", value: 14 }, { kind: "boolean", value: true }, { kind: "blank" }
])("returns NA for unrecognized errors and non-errors ($kind)", value => {
  expect(calculate(value)).toEqual({ kind: "error", value: "#N/A" });
});
