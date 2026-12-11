import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("recalculates uncached ISFORMULA arrays and scalar controls after changing formulas", async () => {
  const input = await readFile(new URL("./fixtures/isformula-reduced.xlsx", import.meta.url));
  const original = read(input, { xlfn: true, sheetStubs: true }).Sheets.Checks!;
  let book = await readXlsx(input, context);
  for (const edited of [false, true]) {
    if (edited) {
      for (const [row, text] of [[0, "=1/0"], [1, "2"], [2, "=1+1"]] as const) {
        book = setCellText(book, { sheet: book.sheets[0]!.id,
          startRow: row, endRow: row, startColumn: 0, endColumn: 0 }, text, context);
      }
    }
    const calculated = recalculateWorkbook(book, context, true);
    const expected = edited ? [true, false, true, 3, true, false] : [false, true, true, 3, false, true];
    for (const [row, value] of expected.entries()) {
      expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2)!.value)
        .toEqual({ kind: typeof value === "boolean" ? "boolean" : "number", value });
    }
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    for (const [row, value] of expected.entries()) {
      const address = `C${row + 1}`;
      expect(saved[address]).toMatchObject({ t: typeof value === "boolean" ? "b" : "n", v: value });
      expect(saved[address]!.f).toBe(original[address]!.f!.replaceAll("ISFORMULA", "_xlfn.ISFORMULA"));
    }
    expect(saved.A1).toMatchObject(edited ? { t: "e", v: 7, f: "1/0" } : { t: "n", v: 1 });
    expect(saved.A2).toMatchObject(edited ? { t: "n", v: 2 } : { t: "n", v: 2, f: "1+1" });
    expect(saved.A3).toMatchObject(edited ? { t: "n", v: 2, f: "1+1" } : { t: "e", v: 42, f: "NA()" });
    book = await readXlsx(bytes, context);
    for (const cell of calculated.sheets[0]!.cells) {
      const restored = book.sheets[0]!.cells.find(saved => saved.row === cell.row && saved.column === cell.column)!;
      expect(restored.value).toEqual(cell.value);
      if (cell.formula) expect(restored.formula).toBe(cell.formula);
    }
  }
});

// Original public Excel caches and license: fixtures/isformula-NOTICE.md.
it("matches the public Excel ISFORMULA spill, including error formulas, and preserves its bounds", async () => {
  const input = await readFile(new URL("./fixtures/isformula-excel.xlsx", import.meta.url));
  const original = read(input, { xlfn: true }).Sheets.Sheet1!;
  let book = await readXlsx(input, context);
  for (const edited of [false, true]) {
    if (edited) {
      book = setCellText(book, { sheet: book.sheets[0]!.id,
        startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 }, "=NA()", context);
      book = setCellText(book, { sheet: book.sheets[0]!.id,
        startRow: 4, endRow: 4, startColumn: 0, endColumn: 0 }, "5", context);
    }
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Sheet1!;
    expect(saved.G2!.f).toBe(original.G2!.f);
    for (let row = 2; row <= 16; row++) {
      const address = `G${row}`;
      const value = edited && row === 2 ? true : edited && row === 5 ? false : original[address]!.v;
      expect(saved[address], address).toMatchObject({ t: "b", v: value, F: "G2:G16" });
    }
    for (const address of ["A3", "A4", "A7", "A9", "A11", "A12", "A13", "A14"]) {
      expect(saved[address], address).toMatchObject({ t: original[address]!.t, v: original[address]!.v });
      if (original[address]!.f) expect(saved[address]!.f).toBe(original[address]!.f);
    }
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
    for (let row = 1; row < 16; row++) {
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 6)!.value)
        .toEqual(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 6)!.value);
    }
  }
});

it("preserves rectangular and horizontal Boolean arrays through XLSX export and reimport", async () => {
  const sheet = utils.aoa_to_sheet([[1, true, "text"], [null, null, null]]);
  sheet.A2 = { t: "e", v: 7, f: "1/0" };
  sheet.B2 = { t: "n", v: 2, f: "1+1" };
  utils.sheet_set_array_formula(sheet, "E1:G2", "_xlfn.ISFORMULA(A1:C2)");
  utils.sheet_set_array_formula(sheet, "I1:K1", "_xlfn.ISFORMULA(A2:C2)");
  for (const range of ["E1:G2", "I1:K1"]) {
    const bounds = utils.decode_range(range);
    for (let row = bounds.s.r; row <= bounds.e.r; row++) for (let column = bounds.s.c; column <= bounds.e.c; column++) {
      Object.assign(sheet[utils.encode_cell({ r: row, c: column })]!, { t: "b", v: false });
    }
  }
  sheet.M1 = { t: "n", v: 999, f: "ROWS(_xlfn.ISFORMULA(A1:C2))" };
  sheet.M2 = { t: "n", v: 999, f: "COLUMNS(_xlfn.ISFORMULA(A1:C2))" };
  sheet["!ref"] = "A1:M2";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  const calculated = recalculateWorkbook(await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context), context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(bytes, { xlfn: true }).Sheets.S!;
  for (const [range, expected] of [["E1:G2", [[false, false, false], [true, true, false]]], ["I1:K1", [[true, true, false]]]] as const) {
    const bounds = utils.decode_range(range);
    for (const [row, values] of expected.entries()) for (const [column, value] of values.entries()) {
      expect(saved[utils.encode_cell({ r: bounds.s.r + row, c: bounds.s.c + column })])
        .toMatchObject({ t: "b", v: value, F: range });
    }
  }
  expect(saved.M1).toMatchObject({ t: "n", v: 2 });
  expect(saved.M2).toMatchObject({ t: "n", v: 3 });
  expect(saved.E1!.f).toBe("_xlfn.ISFORMULA(A1:C2)");
  expect(saved.I1!.f).toBe("_xlfn.ISFORMULA(A2:C2)");
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  for (const cell of calculated.sheets[0]!.cells) {
    expect(restored.sheets[0]!.cells.find(saved => saved.row === cell.row && saved.column === cell.column)!.value).toEqual(cell.value);
  }
});
