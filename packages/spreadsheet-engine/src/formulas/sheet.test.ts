import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["=SHEET(0)", "#N/A"], ["=SHEET(1/0)", "#DIV/0!"], ['=SHEET("")', "#N/A"],
  ["=SHEET(TRUE)", "#N/A"], ["=SHEET(#REF!)", "#REF!"],
  ["=SHEET()", 1], ['=SHEET("checks")', 1], ["=SHEETS()", 2],
  ['=SHEET("Other")', 2], ['=SHEET("absent")', "#NUM!"],
  ["=SHEET(A1)", 1], ["=SHEET(A2)", 1], ["=SHEET(A3)", 1],
  ["=SHEET(A4)", 1], ["=SHEET(A1:A4)", 1],
  ["=SHEET(Other!A1)", 2], ['=SHEET(INDIRECT("Other!A1"))', 2],
  ["=SHEET(0,1)", "#N/A"]
] as const)("evaluates %s without coercing references", (formula, expected) => {
  const inputs: CellValue[] = [
    { kind: "number", value: 0 }, { kind: "string", value: "Other" },
    { kind: "error", value: "#DIV/0!" }, { kind: "boolean", value: true }
  ];
  const book = recalculateWorkbook({ sheets: [
    { id: "checks", name: "Checks", cells: [
      ...inputs.map((value, row) => ({ row, column: 0, value })),
      { row: 0, column: 1, formula, value: { kind: "blank" } }
    ] },
    { id: "other", name: "Other", cells: [{ row: 0, column: 0, value: { kind: "error", value: "#N/A" } }] }
  ] }, { own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } }, true);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(
    { kind: typeof expected === "number" ? "number" : "error", value: expected });
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 0).map(cell => cell.value)).toEqual(inputs);
});
