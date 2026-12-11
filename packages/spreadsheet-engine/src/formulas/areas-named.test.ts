import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 10000, workbookWork: 10000000 }
};
const number = (value: number): CellValue => ({ kind: "number", value });
const error = (value: string): CellValue => ({ kind: "error", value });
const cases: [string, CellValue][] = [
  ["=AREAS(multi)", number(2)],
  ["=AREAS((A1:B2,B2:C3))", number(2)],
  ["=AREAS(nested)", number(4)],
  ["=AREAS((A1:B2,(B2:C3,(A1:B2,A1:B2))))", number(4)],
  ["=AREAS((multi,single))", number(3)],
  ["=AREAS(single)", number(1)],
  ["=AREAS(one_cell)", number(1)],
  ["=AREAS(Checks!A:A)", number(1)],
  ["=AREAS(7)", error("#VALUE!")],
  ["=AREAS({1,2})", error("#VALUE!")],
  ["=AREAS(missing)", error("#VALUE!")],
  ["=AREAS(#REF!)", error("#REF!")],
  ["=AREAS(1/0)", error("#VALUE!")],
];
function workbook(): Workbook {
  return { names: [
    { name: "multi", expression: "=Checks!$A$1:$B$2,Checks!$B$2:$C$3" },
    { name: "nested", expression: "=(multi,(single,single))" },
    { name: "single", expression: "=Checks!$A$1:$B$2" },
    { name: "one_cell", expression: "=Checks!$A$1" }
  ], sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: error("#DIV/0!") },
    ...cases.map(([formula], row) => ({ row, column: 4, formula, value: number(99) }))
  ] }] };
}
it.each(cases)("counts resolved reference areas: %s", (formula, expected) => {
  const book: Workbook = { ...workbook(), sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 4, formula, value: number(99) }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual(expected);
});
it("preserves defined names and live formulas through XLSX recalculation and round-trip", async () => {
  let book = await readXlsx(await createXlsxWriter("2008")(workbook(), [], context), context);
  const names = book.names;
  const formulas = book.sheets[0]!.cells.filter(cell => cell.column === 4).map(cell => cell.formula);
  for (let pass = 0; pass < 2; pass++) {
    book = recalculateWorkbook(book, context, true);
    book = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    expect(book.names).toEqual(names);
    expect(book.sheets[0]!.cells.find(cell => cell.column === 0)!.value).toEqual(error("#DIV/0!"));
    for (const [row, [, value]] of cases.entries()) {
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 4))
        .toMatchObject({ formula: formulas[row], value, cachedResult: value });
    }
  }
});
it("enforces the calculation work budget without mutating the source", () => {
  const book = workbook();
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 10 } }, true))
    .toThrow("ssconvert workbook work limit exceeded");
  expect(book.sheets[0]!.cells[1]!.value).toEqual(number(99));
});

it("matches the independent Excel cache for a two-area defined name", async () => {
  let book = await readXlsx(await readFile(new URL("./fixtures/ironcalc-union-intersection.xlsx", import.meta.url)), context);
  const original = book.sheets.find(sheet => sheet.name === "Names")!.cells.find(cell => cell.row === 14 && cell.column === 1)!;
  expect(original).toMatchObject({ formula: "=AREAS(multi)", value: number(2) });
  const names = book.names;
  for (let pass = 0; pass < 2; pass++) {
    book = recalculateWorkbook(book, context, true);
    const result = book.sheets.find(sheet => sheet.name === "Names")!.cells.find(cell => cell.row === 14 && cell.column === 1)!;
    expect(result).toMatchObject({ formula: original.formula, value: number(2), cachedResult: number(2) });
    book = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    for (const name of names!) expect(book.names).toContainEqual(name);
  }
});
