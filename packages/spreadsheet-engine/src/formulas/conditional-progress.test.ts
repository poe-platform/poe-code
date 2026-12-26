import { expect, it, vi } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import * as database from "./functions/database.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 1000, sheets: 2, operations: 1000000, workbookWork: 1000000 }
};

function calculate(name: "COUNTIF" | "SUMIFS", rows: number): number {
  const cells: Cell[] = [];
  let expected = 0;
  for (let row = 0; row < rows; row++) {
    cells.push(
      { row, column: 0, value: { kind: "string", value: row % 3 === 0 ? "red" : "blue" } },
      { row, column: 1, value: { kind: "number", value: row + 1 } },
      { row, column: 2, value: { kind: "number", value: row % 2 } }
    );
    if (row % 3 === 0 && (name === "COUNTIF" || row % 2 === 0)) expected += name === "COUNTIF" ? 1 : row + 1;
  }
  const formula = name === "COUNTIF" ? '=COUNTIF(\'Input Data\'!A:A,"red")'
    : `=SUMIFS('Input Data'!B1:B${rows},'Input Data'!A1:A${rows},"red",'Input Data'!C1:C${rows},0)`;
  const book: Workbook = { sheets: [
    { id: "input", name: "Input Data", cells },
    { id: "report", name: "Report", cells: [{ row: 0, column: 0, formula, value: { kind: "blank" } }] }
  ] };
  let work = 0;
  const result = recalculateWorkbook(book, context, true, undefined, {
    target: { sheet: "report", row: 0, column: 0 }, tick() { work++; }
  });
  expect(result.sheets[1]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
  return work;
}

it("matches each stored COUNTIF cell once across source-cell suspension", () => {
  const criterion = vi.spyOn(database, "criterion");
  try {
    calculate("COUNTIF", 32);
    // One comparison per stored cell, plus one for the missing whole-column tail.
    expect(criterion).toHaveBeenCalledTimes(33);
  } finally { criterion.mockRestore(); }
});

it.each(["COUNTIF", "SUMIFS"] as const)("keeps %s caller work linear across source-cell suspension", name => {
  const small = calculate(name, 16), large = calculate(name, 32);
  expect(large).toBeGreaterThan(small);
  expect(large).toBeLessThan(small * 2.5);
});
