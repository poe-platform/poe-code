import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("recalculates the zero-cache spill workbook and preserves its live Excel arrays", async () => {
  const input = await readFile(new URL("./fixtures/anchorarray.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const name = book.sheets[0]!.name;
  const before = read(input, { xlfn: true }).Sheets[name]!, after = read(output, { xlfn: true }).Sheets[name]!;
  expect([after.A1!.v, after.B1!.v, after.A2!.v, after.B2!.v]).toEqual([1, 0, 0, 1]);
  for (const address of ["D1", "D2", "D3"]) {
    expect(after[address]).toMatchObject({ t: "n", v: 2, F: before[address]!.F, f: before[address]!.f });
  }
  expect(after.A1!.F).toBe("A1:B2");
  expect(after.A1!.f).toBe("_xlfn.MUNIT(2)");
  const reopened = await readXlsx(output, context);
  expect(reopened.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
});

it("matches the independent Excel inverse and refreshes the spill and dependents after source edits", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-matrix.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  let book = await readXlsx(input, context);
  for (const scale of [1, 2]) {
    if (scale === 2) book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row >= 15 && cell.row <= 17 && cell.column <= 2 && cell.value.kind === "number"
        ? { ...cell, value: { kind: "number", value: cell.value.value * 2 } } : cell) })) };
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
    for (const column of ["A", "B", "C"]) {
      for (let row = 16; row <= 18; row++) expect(after[`${column}${row}`])
        .toMatchObject({ t: "n", v: before[`${column}${row}`]!.v * scale });
      for (let row = 21; row <= 23; row++) expect(after[`${column}${row}`])
        .toMatchObject({ t: "n", v: before[`${column}${row}`]!.v * scale, F: "A21:C23" });
      for (let row = 26; row <= 28; row++) expect(after[`${column}${row}`])
        .toMatchObject({ t: "n", v: expect.closeTo(before[`${column}${row}`]!.v / scale, 12), F: "A26:C28" });
    }
    expect(after.A26!.f).toBe("MINVERSE(_xlfn.ANCHORARRAY(A21))");
    expect(after.A21!.f).toBe(before.A21!.f);
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});

it.each(["=1/0", "=42"])("serializes Excel error caches for a failed or absent spill anchor %s", async expression => {
  const output = await createXlsxWriter("2008")(recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: expression, value: { kind: "number", value: 99 } },
    { row: 0, column: 1, formula: "=SUM(ANCHORARRAY(A1))", value: { kind: "number", value: 99 } }
  ] }] }, context, true), [], context);
  const sheet = read(output, { xlfn: true }).Sheets.Checks!;
  expect(sheet.B1).toMatchObject({ t: "e", v: expression === "=1/0" ? 7 : 23, f: "SUM(_xlfn.ANCHORARRAY(A1))" });
  const reopened = await readXlsx(output, context);
  expect(reopened.sheets[0]!.cells[1]!.cachedResult).toEqual({ kind: "error", value: expression === "=1/0" ? "#DIV/0!" : "#REF!" });
});
