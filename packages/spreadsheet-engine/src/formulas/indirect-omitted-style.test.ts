import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ['INDIRECT("R2C2",)', 22, "#REF!"],
  ['INDIRECT("B2",)', "#REF!", 22],
  ['INDIRECT("R2C2",FALSE)', 22, 22],
  ['INDIRECT("R2C2",0)', 22, 22],
  ['INDIRECT("R2C2",A3)', 22, 22],
  ['INDIRECT("B2")', 22, 22],
  ['INDIRECT("R2C2")', "#REF!", "#REF!"],
  ['INDIRECT("B2",TRUE)', 22, 22],
  ['INDIRECT("R2C2",1/0)', "#DIV/0!", "#DIV/0!"],
  ['INDIRECT("R2C2",,1)', "#N/A", "#N/A"],
  ['ADDRESS(2,2,,,)', "$B$2", "$B$2"]
] as const)("preserves Excel and Gnumeric argument conventions for %s", (source, excel, native) => {
  for (const [grammar, expected] of [[excelGrammar, excel], [gnumericGrammar, native]] as const) {
    const parsed = parseExpression(`=${source}`, { grammar, position: { sheet: "s", row: 0, column: 6 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const formula = serializeExpression(parsed.document, gnumericGrammar, false);
    const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
      { row: 1, column: 1, value: { kind: "number", value: 22 } },
      { row: 0, column: 6, formula, value: { kind: "blank" } }
    ] }] };
    const result = recalculateWorkbook(book, context, true).sheets[0]!.cells[1]!.value;
    expect(result).toEqual({ kind: typeof expected === "number" ? "number" : expected.startsWith("#") ? "error" : "string", value: expected });
  }
});

it("recalculates the original Excel array and dependent caches after an input edit", async () => {
  const input = await readFile(new URL("./fixtures/indirect-excel.xlsx", import.meta.url));
  const before = read(input).Sheets.r1c1_notation!;
  let book = await readXlsx(input, context);
  // Start from Excel's clean caches, so this also checks static dependency discovery.
  const sheet = book.sheets.find(sheet => sheet.name === "r1c1_notation")!;
  const target = { sheet: sheet.id, startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 };
  book = setCellText(book, target, "23", context);
  book = recalculateWorkbook(book, context);
  let saved = read(await createXlsxWriter("2008")(book, [], context)).Sheets.r1c1_notation!;
  for (const address of ["E6", "L7"]) expect(saved[address]).toMatchObject({ t: "n", v: 23 });
  // Restore the original input and compare every cached formula on the affected sheet.
  book = recalculateWorkbook(setCellText(book, target, "5", context), context);
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    saved = read(output).Sheets.r1c1_notation!;
    for (const [address, cell] of Object.entries(before)) {
      if (cell.f) expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
    }
    expect(saved.E6).toMatchObject({ f: 'INDIRECT("R2C2",)', t: "n", v: 5 });
    book = await readXlsx(output, context);
  }
});

it("tracks live R1C1 selectors and keeps caller work limits", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "R2C2" } },
    { row: 1, column: 1, value: { kind: "number", value: 22 } },
    { row: 2, column: 1, value: { kind: "number", value: 33 } },
    { row: 0, column: 6, formula: '=EXCEL.INDIRECT(A1,)', value: { kind: "blank" } }
  ] }] };
  let result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells[3]!.value).toEqual({ kind: "number", value: 22 });
  result = setCellText(result, { sheet: "s", startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, "R3C2", context);
  result = recalculateWorkbook(result, context);
  expect(result.sheets[0]!.cells[3]!.value).toEqual({ kind: "number", value: 33 });
  result = setCellText(result, { sheet: "s", startRow: 2, endRow: 2, startColumn: 1, endColumn: 1 }, "44", context);
  expect(recalculateWorkbook(result, context).sheets[0]!.cells[3]!.value).toEqual({ kind: "number", value: 44 });
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 1 } }, true))
    .toThrow("ssconvert workbook work limit exceeded");
});

it.each(['"B2"', '"R2C2"'])("preserves native omitted A1 style when exporting %s to Excel", reference => {
  const parsed = parseExpression(`=INDIRECT(${reference},)`, {
    grammar: gnumericGrammar, position: { sheet: "s", row: 0, column: 6 }
  });
  if (!parsed.ok) throw new Error("Invalid native formula");
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(`=INDIRECT(${reference},TRUE)`);
});

it("invalidates every array output when an omitted-style INDIRECT target changes", () => {
  const input: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 1, column: 1, value: { kind: "number", value: 22 } },
    { row: 2, column: 1, value: { kind: "number", value: 33 } }
  ], formulaGroups: [{ id: "a", kind: "array", expression: '=EXCEL.INDIRECT({"R2C2";"R3C2"},)',
    range: { startRow: 0, endRow: 1, startColumn: 6, endColumn: 6 } }] }] };
  const first = recalculateWorkbook(input, context, true);
  expect(first.sheets[0]!.cells.filter(cell => cell.column === 6).map(cell => cell.value))
    .toEqual([22, 33].map(value => ({ kind: "number", value })));
  const edited = setCellText(first, { sheet: "s", startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 }, "44", context);
  expect(edited.sheets[0]!.cells.filter(cell => cell.column === 6).map(cell => cell.formulaDirty)).toEqual([true, true]);
  expect(recalculateWorkbook(edited, context).sheets[0]!.cells.filter(cell => cell.column === 6).map(cell => cell.value))
    .toEqual([44, 33].map(value => ({ kind: "number", value })));
});
