import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const names = ["DMIN", "DMAX", "DAVERAGE"];
const criteria = ["North", "Blank", "Text", "East", "Error"];
const number = (value: number) => ({ kind: "number" as const, value });
const error = (value: string) => ({ kind: "error" as const, value });
const empty = [number(0), number(0), error("#DIV/0!")];
const numeric = [number(10), number(20), number(15)];

function workbook(grammar = excelGrammar): Workbook {
  return { sheets: [{ id: "s", name: "Records", cells: [
    ...["Region", "Amount"].map((value, column) => ({ row: 0, column, value: { kind: "string" as const, value } })),
    ...[number(10), number(20), { kind: "blank" } as CellValue, { kind: "string", value: "ignored" } as CellValue, error("#N/A")]
      .flatMap((value, index) => [
        { row: index + 1, column: 0, value: { kind: "string" as const, value: ["East", "East", "Blank", "Text", "Error"][index]! } },
        { row: index + 1, column: 1, value }
      ]),
    ...criteria.flatMap((value, index) => [
      { row: 0, column: index + 3, value: { kind: "string" as const, value: "Region" } },
      { row: 1, column: index + 3, value: { kind: "string" as const, value } },
      ...names.map((name, row) => {
        const column = index + 3, position = { sheet: "s", row: row + 3, column };
        const address = utils.encode_col(column);
        const source = `=${name}(A1:B6,"Amount",${address}1:${address}2)`;
        const parsed = parseExpression(source, { grammar, position });
        if (!parsed.ok) throw new Error(parsed.diagnostic.message);
        expect(serializeExpression(parsed.document, grammar, false, true)).toBe(source);
        return { row: position.row, column, formula: serializeExpression(parsed.document, gnumericGrammar, false, true), value: { kind: "blank" as const } };
      })
    ])
  ] }] };
}

// Excel: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATABASE/DMIN_DMAX_DAVERAGE_DSUM.xlsx, B37:D37.
// LibreOffice 24.2.7 agrees; native Gnumeric 1.12.56 uses #NUM! for empty sets.
it.each([excelGrammar, gnumericGrammar])("preserves $id database aggregate conventions", grammar => {
  const book = recalculateWorkbook(workbook(grammar), context, true);
  const expectedEmpty = grammar === excelGrammar ? empty : names.map(() => error("#NUM!"));
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual([
    ...expectedEmpty, ...expectedEmpty, ...expectedEmpty, ...numeric, ...names.map(() => error("#N/A"))
  ]);
});

it.each([excelGrammar, gnumericGrammar])("keeps $id formulas live through XLSX and criteria changes", async grammar => {
  const source = workbook(grammar);
  const sheet = utils.aoa_to_sheet([]);
  for (const cell of source.sheets[0]!.cells) {
    const address = utils.encode_cell({ r: cell.row, c: cell.column });
    if (cell.formula) {
      sheet[address] = { t: "n", f: `${grammar === gnumericGrammar ? "_xlfngnumeric." : ""}${names[cell.row - 3]}(A1:B6,"Amount",${utils.encode_col(cell.column)}1:${utils.encode_col(cell.column)}2)` };
    } else if (cell.value.kind !== "blank") {
      sheet[address] = { t: cell.value.kind === "number" ? "n" : cell.value.kind === "error" ? "e" : "s", v: cell.value.kind === "error" ? 42 : cell.value.value };
    }
  }
  sheet["!ref"] = "A1:H6";
  const input = utils.book_new();
  utils.book_append_sheet(input, sheet, "Records");
  let book = await readXlsx(write(input, { type: "buffer", bookType: "xlsx" }), context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula);
  const expectedEmpty = grammar === excelGrammar ? empty : names.map(() => error("#NUM!"));
  for (const criterion of ["North", "East", "North"]) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 1 && cell.column === 3 ? { ...cell, value: { kind: "string" as const, value: criterion } } : cell) })) };
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output).Sheets.Records!;
    book = await readXlsx(output, context);
    const cells = book.sheets[0]!.cells.filter(cell => cell.formula);
    expect(cells.map(cell => cell.formula)).toEqual(formulas);
    for (const cell of cells) {
      const expected = cell.column === 6 ? numeric[cell.row - 3]! : cell.column === 7 ? error("#N/A")
        : cell.column === 3 && criterion === "East" ? numeric[cell.row - 3]! : expectedEmpty[cell.row - 3]!;
      expect(cell).toMatchObject({ value: expected, cachedResult: expected, formulaDirty: false });
      const address = utils.encode_cell({ r: cell.row, c: cell.column });
      expect(saved[address]!.f).toBe(sheet[address]!.f);
      expect(saved[address]!.t).toBe(expected.kind === "number" ? "n" : "e");
      expect(saved[address]!.v).toBe(expected.kind === "number" ? expected.value : expected.value === "#N/A" ? 42 : expected.value === "#NUM!" ? 36 : 7);
    }
  }
});
