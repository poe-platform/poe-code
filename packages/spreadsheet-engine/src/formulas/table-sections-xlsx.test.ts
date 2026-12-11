import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["table-sections.xlsx", "ironcalc-table-sections.xlsx"])("recalculates live table section unions through XLSX reimport: %s", async fixture => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
  const source = read(input, { sheetStubs: true });
  let book = await readXlsx(input, context);
  const expected = book.sheets.flatMap((sheet, index) => sheet.cells.filter(cell => cell.formula).map(cell => {
    const address = `${String.fromCharCode(65 + cell.column)}${cell.row + 1}`;
    const original = source.Sheets[sheet.name]![address]!;
    const value = fixture.startsWith("ironcalc") ? original.v : cell.column === 1 ? 60 :
      [60, index === 0 ? 120 : 60, 4, index === 0 ? 4 : 3, 60][cell.row];
    return { sheet: sheet.name, address, formula: original?.f ?? cell.formula!.slice(1), value };
  }));
  // Remove every formula cache so imported Excel results cannot mask a failure.
  book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.formula ? { ...cell, value: { kind: "blank" as const } } : cell) })) };
  const tables = book.sheets.map(sheet => sheet.unsupportedRecords?.filter(record => record.kind === "table").map(record => record.data));
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes);
    for (const result of expected) expect(saved.Sheets[result.sheet]![result.address]).toMatchObject({ f: result.formula, t: "n", v: result.value });
    book = await readXlsx(bytes, context);
    expect(book.sheets.map(sheet => sheet.unsupportedRecords?.filter(record => record.kind === "table").map(record => record.data))).toEqual(tables);
  }
  // The references must still read the table after a data edit.
  book = { ...book, sheets: book.sheets.map((sheet, index) => index ? sheet : { ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 15 } } : cell) }) };
  const changed = read(await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context));
  const column = fixture.startsWith("ironcalc") ? "F" : "G";
  expect(changed.Sheets[book.sheets[0]!.name]![`${column}1`]).toMatchObject({ t: "n", v: 65 });
  expect(changed.Sheets[book.sheets[0]!.name]![`${column}2`]).toMatchObject({ t: "n", v: 130 });
});
