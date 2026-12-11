import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["NC.4", "Rate.Commission", "NC_1", "local"])("recalculates uncached %s references after XLSX reimport and input changes", async name => {
  const source = utils.book_new();
  utils.book_append_sheet(source, { "!ref": "A1:B2", A1: { t: "n", v: 7 }, B1: { t: "n", f: name }, B2: { t: "n", f: "A1" } }, "Checks");
  source.Workbook = { Names: [{ Name: name, Ref: "Checks!$A$1" }] };
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const value of [7, 9]) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const output = read(bytes);
    expect(output.Sheets.Checks!.B1).toMatchObject({ t: "n", v: value, f: name });
    expect(output.Sheets.Checks!.B2).toMatchObject({ t: "n", v: value, f: "A1" });
    expect(output.Workbook!.Names!.find(entry => entry.Name === name)).toEqual({ Name: name, Ref: "'Checks'!$A$1" });
    book = await readXlsx(bytes, context);
  }
});

it("matches public Excel named-cell caches and retains local name shadowing", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-defined-names.xlsx", import.meta.url));
  const reference = read(input);
  let book = await readXlsx(input, context);
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const output = read(bytes);
    for (const name of reference.Workbook!.Names!) {
      const exported = output.Workbook!.Names!.find(entry => entry.Name === name.Name && entry.Sheet === name.Sheet);
      expect(exported).toBeDefined();
      expect(exported!.Ref.split("'").join("")).toBe(name.Ref.split("'").join(""));
    }
    let formulas = 0;
    for (const [sheet, cells] of Object.entries(reference.Sheets)) {
      for (const [address, cell] of Object.entries(cells)) {
        if (!cell.f) continue;
        expect(output.Sheets[sheet]![address], `${sheet}!${address}`).toMatchObject({ t: cell.t, v: cell.v });
        expect(output.Sheets[sheet]![address]!.f).toBeTruthy();
        formulas++;
      }
    }
    expect(formulas).toBeGreaterThan(20);
    book = await readXlsx(bytes, context);
  }
});

it("recalculates the public Rate.Commission reference after its input changes", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-named-ranges.xlsx", import.meta.url));
  const reference = read(input);
  expect(reference.Sheets.Tests!.E53).toMatchObject({ f: "Rate.Commission", t: "n", v: 0.05 });
  let book = await readXlsx(input, context);
  for (const value of [0.05, 0.09]) {
    book = { ...book, sheets: book.sheets.map(sheet => sheet.name !== "Inputs" ? sheet : ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 1 && cell.column === 4 ? { ...cell, value: { kind: "number" as const, value } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const output = read(bytes);
    expect(output.Sheets.Tests!.E53).toMatchObject({ t: "n", v: value, f: "Rate.Commission" });
    expect(output.Workbook!.Names!.find(entry => entry.Name === "Rate.Commission")).toMatchObject({ Ref: "'Inputs'!$E$2" });
    book = await readXlsx(bytes, context);
  }
});

it("preserves local dotted-name shadowing, qualified names and live array dimensions", async () => {
  const source = utils.book_new();
  for (const [index, sheet] of ["Global", "Local"].entries()) {
    utils.book_append_sheet(source, {
      "!ref": "A1:D1", A1: { t: "n", v: index ? 11 : 7 }, B1: { t: "n", f: "NC.4" },
      C1: { t: "n", f: "'Local'!NC.4" }, D1: { t: "n", f: "NC.4*2", F: "D1:D1" }
    }, sheet);
  }
  source.Workbook = { Names: [
    { Name: "NC.4", Ref: "Global!$A$1" }, { Name: "NC.4", Ref: "Local!$A$1", Sheet: 1 }
  ] };
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const increment of [0, 2]) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 0 && cell.column === 0 && cell.value.kind === "number"
        ? { ...cell, value: { kind: "number" as const, value: cell.value.value + increment } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const output = read(bytes);
    for (const [index, sheet] of ["Global", "Local"].entries()) {
      const value = (index ? 11 : 7) + increment;
      expect(output.Sheets[sheet]!.B1).toMatchObject({ t: "n", v: value, f: "NC.4" });
      expect(output.Sheets[sheet]!.C1).toMatchObject({ t: "n", v: 11 + increment, f: "'Local'!NC.4" });
      expect(output.Sheets[sheet]!.D1).toMatchObject({ t: "n", v: value * 2, f: "NC.4*2", F: "D1" });
    }
    expect(output.Workbook!.Names!.filter(entry => entry.Name === "NC.4")).toEqual([
      { Name: "NC.4", Ref: "'Global'!$A$1" }, { Name: "NC.4", Ref: "'Local'!$A$1", Sheet: 1 }
    ]);
    book = await readXlsx(bytes, context);
  }
});
