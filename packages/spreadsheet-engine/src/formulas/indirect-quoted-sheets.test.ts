import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { setCellText } from "../workbook/updates/index.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { quoteFormulaString, serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 10000 }
};
const sheetNames = ["East", "West Coast", "O'Brien", "東京", "O'Brien 東京"];

function workbook(formulas: readonly string[]): Workbook {
  return { sheets: [{ id: "summary", name: "Summary", cells: formulas.map((formula, row) => {
    const parsed = parseExpression(formula, { grammar: excelGrammar, position: { sheet: "summary", row, column: 2 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    return { row, column: 2, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } };
  }) }, ...sheetNames.map((name, index) => ({ id: name, name,
    cells: [1, 2, 3].map(row => ({ row, column: 1, value: { kind: "number" as const, value: (index + 1) * 11 } }))
  }))] };
}

it.each(sheetNames)("calculates direct and INDIRECT cells and ranges on %s through XLSX export", async name => {
  const sheet = quoteFormulaString(name, "'", excelGrammar);
  const formulas = [`=${sheet}!B2`, `=INDIRECT("${sheet}!B2")`, `=SUM(${sheet}!B2:B4)`, `=SUM(INDIRECT("${sheet}!B2:B4"))`];
  const book = recalculateWorkbook(workbook(formulas), context, true);
  const value = (sheetNames.indexOf(name) + 1) * 11;
  const values = [value, value, value * 3, value * 3].map(value => ({ kind: "number", value }));
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(values);
  const saved = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  expect(saved.sheets[0]!.cells.every(cell => cell.formula)).toBe(true);
  expect(saved.sheets[0]!.cells.filter(cell => cell.row % 2 === 1).map(cell => cell.formula))
    .toEqual(book.sheets[0]!.cells.filter(cell => cell.row % 2 === 1).map(cell => cell.formula));
  expect(saved.sheets[0]!.cells.map(cell => cell.cachedResult)).toEqual(values);
  expect(recalculateWorkbook(saved, context, true).sheets[0]!.cells.map(cell => cell.value)).toEqual(values);
});

it("recalculates a live selector after edits between plain and quoted sheet names", async () => {
  let book = workbook([
    `=INDIRECT("'"&SUBSTITUTE(A2,"'","''")&"'!B2")`,
    `=SUM(INDIRECT("'"&SUBSTITUTE(A2,"'","''")&"'!B2:B4"))`
  ]);
  for (const name of ["East", "O'Brien 東京", "West Coast", "O'Brien", "東京", "East"]) {
    book = setCellText(book, { sheet: book.sheets[0]!.id, startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 }, name, context);
    book = recalculateWorkbook(book, context);
    const value = (sheetNames.indexOf(name) + 1) * 11;
    expect(book.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value))
      .toEqual([value, value * 3].map(value => ({ kind: "number", value })));
    book = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  }
});

it.each([
  ["'O\\'Brien'!B2", true, 33],
  ["'O\\'Brien'!R2C2", false, 33],
  ["East!R2C2", false, 11],
  ["East!R[1]C[-1]", false, 11],
  ["East!B2", true, 11],
  ["'Missing''Sheet'!B2", true, "#REF!"],
  ["'O'Brien'!B2", true, "#REF!"],
  ["'O''Brien!B2", true, "#REF!"],
  ["'O''Brien'!B0", true, "#REF!"],
  ["'O''Brien'!B2+1", true, "#REF!"],
  ["'O''Brien'!R[-1]C2", false, "#REF!"],
  ["'O''Brien'!B2", false, "#REF!"]
] as const)("resolves %s with A1=%s as %s", (reference, a1, value) => {
  const book = recalculateWorkbook(workbook([`=INDIRECT(${quoteFormulaString(reference, '"', excelGrammar)},${a1 ? "TRUE" : "FALSE"})`]), context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});
