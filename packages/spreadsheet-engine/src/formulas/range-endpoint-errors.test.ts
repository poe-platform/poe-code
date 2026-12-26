import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { recalculateWorkbook } from "./evaluator.js";

const context = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function workbook(formula: string): Workbook {
  return { sheets: [
    { id: "data", name: "Input Data", cells: [1, 2, 3, 4].map((value, row) => ({
      row, column: 0, value: { kind: "number", value }
    })) },
    { id: "checks", name: "Checks", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }
  ] };
}

// Recorded Gnumeric 1.12.61 results: six invalid endpoints and two controls.
it.each([
  ["=SUM(INDEX('Input Data'!A1:A4,5):INDEX('Input Data'!A1:A4,3))", "#REF!"],
  ["=SUM(INDEX('Input Data'!A1:A4,1):INDEX('Input Data'!A1:A4,5))", "#REF!"],
  ['=SUM(INDIRECT("\'Input Data\'!ZZ0"):INDEX(\'Input Data\'!A1:A4,3))', "#REF!"],
  ['=SUM(INDEX(\'Input Data\'!A1:A4,1):INDIRECT("\'Input Data\'!ZZ0"))', "#REF!"],
  ["=SUM(OFFSET('Input Data'!A1,-1,0):INDEX('Input Data'!A1:A4,3))", "#REF!"],
  ["=SUM(INDEX('Input Data'!A1:A4,1):OFFSET('Input Data'!A1,-1,0))", "#REF!"],
  ["=INDEX('Input Data'!A1:A4,5)", "#REF!"],
  ["=SUM(INDEX('Input Data'!A1:A4,2):INDEX('Input Data'!A1:A4,3))", 5]
] as const)("preserves the result of %s", (formula, value) => {
  const result = recalculateWorkbook(workbook(formula), context, true);
  expect(result.sheets[1]!.cells[0]!.value).toEqual({
    kind: typeof value === "number" ? "number" : "error", value
  });
});

it.each([
  ["INDEX('Input Data'!A1:A4,$B$1)", "5", "2"],
  ["INDIRECT($B$1)", "''Input Data'!ZZ0", "''Input Data'!A2"],
  ["OFFSET('Input Data'!A1,$B$1,0)", "-1", "1"]
])("recovers either endpoint after editing the input to %s", (endpoint, invalid, valid) => {
  for (const range of [
    `${endpoint}:INDEX('Input Data'!A1:A4,3)`,
    `INDEX('Input Data'!A1:A4,3):${endpoint}`
  ]) {
    let book = workbook(`=SUM(${range})`);
    const input = { sheet: "checks", startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 };
    for (const [text, value] of [[valid, 5], [invalid, "#REF!"], [valid, 5]] as const) {
      book = recalculateWorkbook(setCellText(book, input, text, context), context);
      expect(book.sheets[1]!.cells[0]!.value).toEqual({
        kind: typeof value === "number" ? "number" : "error", value
      });
    }
  }
});
