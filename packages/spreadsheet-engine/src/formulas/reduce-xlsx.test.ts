import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };

it("recalculates the public Excel REDUCE cache and preserves its live formula and array bounds", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-map-reduce.xlsx", import.meta.url));
  const original = read(input, { xlfn: true }).Sheets.Sheet1!.E1!;
  let book = await readXlsx(input, context);
  const target = { sheet: book.sheets[0]!.id, row: 0, column: 4 };
  for (const first of [34, 3]) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: first } } :
      cell.row === 0 && cell.column === 4 ? { ...cell, value: { kind: "blank" as const } } : cell) })) };
    // Recalculate E1 independently of the fixture's unrelated MAP formula.
    const calculated = recalculateWorkbook(book, context, true, undefined, { target });
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Sheet1!.E1!;
    expect(saved.t).toBe("n");
    expect(saved.v).toBeCloseTo(first === 34 ? original.v as number : Math.sqrt(99), 12);
    expect(saved.f).toBe(original.f!.split(" ").join(""));
    expect(saved.F).toBe(original.F);
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
    expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 4)!.value)
      .toEqual({ kind: "number", value: saved.v });
  }
});

it("preserves numeric, string, boolean and error caches while keeping REDUCE inputs live", async () => {
  const sheet = utils.aoa_to_sheet([[1, 2], [3, 4]]);
  const formulas = [
    "REDUCE(0,{1,2,3;4,5,6},LAMBDA(x,y,x+y))",
    "REDUCE(10,{1,2,3},LAMBDA(x,y,x+y))",
    "REDUCE(0,A1:B2,LAMBDA(x,y,x*10+y))",
    'REDUCE("",{"a","b";"c","d"},LAMBDA(x,y,x&y))',
    "REDUCE(TRUE,A1:B2,LAMBDA(x,y,AND(x,y>0)))",
    "REDUCE(0,A1:B2,LAMBDA(x,y,x+1/(y-4)))",
    "REDUCE(0,A1:B2,LAMBDA(x,x))"
  ];
  for (const [row, formula] of formulas.entries()) sheet[`D${row + 1}`] = { t: "n", v: 999, f: formula };
  sheet["!ref"] = "A1:D7";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const first of [1, 5]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: first } } : cell) })) };
    const calculated = recalculateWorkbook(book, context, true);
    const expected = [
      { kind: "number", value: 21 }, { kind: "number", value: 16 },
      { kind: "number", value: first * 1000 + 234 }, { kind: "string", value: "abcd" },
      { kind: "boolean", value: true }, { kind: "error", value: "#DIV/0!" }, { kind: "error", value: "#VALUE!" }
    ];
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.cells.filter(cell => cell.column === 3).map(cell => cell.value)).toEqual(expected);
    for (const [row, result] of expected.entries()) {
      const cell = saved[`D${row + 1}`]!;
      expect(cell.t).toBe(result.kind === "number" ? "n" : result.kind === "string" ? "s" : result.kind === "boolean" ? "b" : "e");
      expect(cell.f).toBe(formulas[row]!.replace("REDUCE(", "_xlfn.REDUCE(").replace("LAMBDA(", "_xlfn.LAMBDA("));
    }
  }
});

it("retains a two-dimensional accumulator through XLSX recalculation and reopening", async () => {
  const sheet = utils.aoa_to_sheet([[1, 2], [3, 4]]);
  utils.sheet_set_array_formula(sheet, "D1:E2", "_xlfn.REDUCE(A1:B2,{10,20},_xlfn.LAMBDA(x,y,x+y))");
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  const calculated = recalculateWorkbook(await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context), context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(bytes, { xlfn: true }).Sheets.S!;
  for (const [index, address] of ["D1", "E1", "D2", "E2"].entries()) {
    expect(saved[address]).toMatchObject({ t: "n", v: 31 + index, F: "D1:E2" });
  }
  expect(saved.D1!.f).toBe(sheet.D1!.f);
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  const reopened = recalculateWorkbook(restored, context, true);
  for (const cell of calculated.sheets[0]!.cells) {
    expect(reopened.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!.value).toEqual(cell.value);
  }
});
