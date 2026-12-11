import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
// Excel caches in IronCalc TEXT/T_VALUE_VALUETOTEXT.xlsx confirm blank -> 0
// and Boolean -> #VALUE!. Keep numeric and numeric-text controls alongside them.
const cases: [string, Extract<CellValue, { kind: "number" | "error" }>][] = [
  ["VALUE(A3)", { kind: "number", value: 0 }],
  ["VALUE(TRUE)", { kind: "error", value: "#VALUE!" }],
  ["VALUE(FALSE)", { kind: "error", value: "#VALUE!" }],
  ["VALUE(A2)", { kind: "error", value: "#VALUE!" }],
  ["VALUE(A4)", { kind: "error", value: "#VALUE!" }],
  ["VALUE(A1)", { kind: "number", value: 12.5 }],
  ["VALUE(A5)", { kind: "number", value: 12.5 }],
  ["VALUE(12.5)", { kind: "number", value: 12.5 }],
  ['VALUE("12.5")', { kind: "number", value: 12.5 }],
  ["VALUE(1/0)", { kind: "error", value: "#DIV/0!" }]
];
const book: Workbook = { sheets: [{ id: "s", name: "Values", cells: [
  { row: 0, column: 0, value: { kind: "number", value: 12.5 } },
  { row: 1, column: 0, value: { kind: "boolean", value: true } },
  { row: 3, column: 0, value: { kind: "boolean", value: false } },
  { row: 4, column: 0, value: { kind: "string", value: "12.5" } },
  ...cases.map(([formula], row) => ({ row, column: 1, formula: `=${formula}`, value: { kind: "blank" as const } }))
] }] };

it("evaluates VALUE blanks and Booleans without changing numeric inputs", () => {
  const output = recalculateWorkbook(book, context, true);
  expect(output.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
    .toEqual(cases.map(([, expected]) => expected));
});

it("writes typed VALUE caches while preserving constants and live XLSX formulas", async () => {
  const input = await createXlsxWriter("2008")(book, [], context);
  const imported = await readXlsx(input, context);
  const uncached: Workbook = { ...imported, sheets: imported.sheets.map(sheet => ({
    ...sheet, cells: sheet.cells.map(cell => cell.formula ? { ...cell, value: { kind: "blank" as const } } : cell)
  })) };
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(uncached, context, true), [], context);
  const saved = read(bytes).Sheets.Values!;
  cases.forEach(([formula, expected], index) => {
    expect(saved[`B${index + 1}`]).toMatchObject({
      f: formula, t: expected.kind === "number" ? "n" : "e",
      v: expected.kind === "number" ? expected.value : expected.value === "#DIV/0!" ? 7 : 15
    });
  });
  const reloaded = await readXlsx(bytes, context);
  expect(reloaded.sheets[0]!.cells.filter(cell => cell.column === 0))
    .toMatchObject(book.sheets[0]!.cells.filter(cell => cell.column === 0));
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
    .toEqual(cases.map(([, expected]) => expected));
});
