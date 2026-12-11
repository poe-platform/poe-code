import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("recalculates SORTBY arrays, preserves inputs and formulas, and follows an edited key", async () => {
  const input = await readFile(new URL("./fixtures/sortby.xlsx", import.meta.url));
  let book = await readXlsx(input, context);
  book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [...sheet.cells, { row: 0, column: 7, formula: '=D2&":"&F2', value: { kind: "blank" } }] })) };
  for (const edited of [false, true]) {
    if (edited) book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number", value: 40 } } : cell) })) };
    book = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(book, [], context);
    const sheet = read(bytes).Sheets.Checks!;
    expect([sheet.D2!.v, sheet.D3!.v, sheet.D4!.v]).toEqual(edited ? ["Coffee", "Cake", "Tea"] : ["Coffee", "Tea", "Cake"]);
    expect([sheet.F2!.v, sheet.F3!.v, sheet.F4!.v]).toEqual(edited ? ["Tea", "Cake", "Coffee"] : ["Cake", "Tea", "Coffee"]);
    expect(sheet.H1!.v).toBe(edited ? "Coffee:Tea" : "Coffee:Cake");
    for (const column of ["D", "F"]) {
      expect(sheet[`${column}2`]!.f).toContain("SORTBY(A2:A4,B2:B4,");
      for (let row = 2; row <= 4; row++) expect(sheet[`${column}${row}`]!.F).toBe(`${column}2:${column}4`);
    }
    const before = read(input).Sheets.Checks!;
    for (const address of ["A1", "B1", "A2", "A3", "B3", "A4", "B4"]) {
      expect(sheet[address]).toMatchObject({ t: before[address]!.t, v: before[address]!.v });
    }
    expect(sheet.B2).toMatchObject({ t: "n", v: edited ? 40 : 20 });
    book = await readXlsx(bytes, context);
  }
});

// IronCalc (see fixtures/ironcalc-sort-NOTICE.md): cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/SORT.xlsx (original Excel caches).
it("matches all 34 original Excel SORTBY cached values, including blanks and data errors", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-sort.xlsx", import.meta.url));
  const book = recalculateWorkbook(await readXlsx(input, context), context, true);
  const bytes = await createXlsxWriter("2008")(book, [], context);
  const before = read(input).Sheets.Sheet1!, after = read(bytes).Sheets.Sheet1!;
  for (const column of ["P", "R"]) {
    expect(after[`${column}1`]!.f).toBe(before[`${column}1`]!.f);
    for (let row = 1; row <= 17; row++) {
      const address = `${column}${row}`;
      expect(after[address], address).toMatchObject({ t: before[address]!.t, v: before[address]!.v, F: before[address]!.F });
    }
  }
});
