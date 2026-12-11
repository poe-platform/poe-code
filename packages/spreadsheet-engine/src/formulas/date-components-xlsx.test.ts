import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates uncached Excel special dates, saves formulas and numeric inputs, and updates dependents", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/date-components.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const withDependents = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [
    ...sheet.cells,
    ...[1, 2, 3].map(row => ({ row, column: 4,
      formula: `=SUM(B${row + 1}:D${row + 1})`, value: { kind: "blank" as const } }))
  ] })) };
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(withDependents, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  const expected = [[0, 1, 1900, 1901], [29, 2, 1900, 1931], [1, 3, 1900, 1904]];
  for (const [index, values] of expected.entries()) {
    const row = index + 2;
    expect(after[`A${row}`]).toMatchObject({ t: before[`A${row}`]!.t, v: before[`A${row}`]!.v });
    for (const [column, name] of ["B", "C", "D", "E"].entries()) {
      const address = `${name}${row}`;
      expect(after[address]).toMatchObject({
        t: "n", v: values[column],
        f: name === "E" ? `SUM(B${row}:D${row})` : before[address]!.f
      });
    }
  }
});

it.each(["1900", "1904"] as const)("saves negative date component errors and valid controls in %s XLSX", async dateSystem => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    [-1, [36, 36, 36]], [-0.1, [36, 36, 36]],
    [0, dateSystem === "1900" ? [0, 1, 1900] : [1, 1, 1904]],
    [1, dateSystem === "1900" ? [1, 1, 1900] : [2, 1, 1904]],
    [60, dateSystem === "1900" ? [29, 2, 1900] : [1, 3, 1904]]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([serial]) => [serial]));
  for (let row = 1; row <= cases.length; row++) {
    for (const [column, name] of [["B", "DAY"], ["C", "MONTH"], ["D", "YEAR"]])
      sheet[`${column}${row}`] = { t: "n", f: `${name}(A${row})` };
  }
  sheet["!ref"] = `A1:D${cases.length}`;
  const source = utils.book_new();
  source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
  utils.book_append_sheet(source, sheet, "Dates");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.dateSystem).toBe(dateSystem);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length * 3);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(bytes);
  expect(saved.Workbook!.WBProps!.date1904).toBe(dateSystem === "1904");
  cases.forEach(([serial, expected], index) => {
    const row = index + 1;
    expect(saved.Sheets.Dates![`A${row}`]).toMatchObject({ t: "n", v: serial });
    for (const [column, name] of ["B", "C", "D"].entries()) {
      const address = `${name}${row}`;
      expect(saved.Sheets.Dates![address]).toMatchObject({
        t: serial < 0 ? "e" : "n", v: expected[column], f: sheet[address]!.f
      });
    }
  });
  const reloaded = await readXlsx(bytes, context);
  expect(reloaded.dateSystem).toBe(dateSystem);
  for (const cell of reloaded.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(cell.cachedResult).toEqual(cell.value);
    expect(cell.formulaDirty).toBe(false);
  }
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reloaded.sheets[0]!.cells.map(cell => cell.value));
});
