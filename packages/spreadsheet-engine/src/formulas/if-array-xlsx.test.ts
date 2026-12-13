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

it("matches public Excel IF arrays and preserves live formulas through XLSX 2008", async () => {
  // Original Excel caches from IronCalc; see fixtures/ironcalc-if-array-NOTICE.md.
  const input = await readFile(new URL("./fixtures/ironcalc-if-array.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  let book = await readXlsx(input, context);
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(original);
    expect(calculated.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!") || !cell.F || cell.t === "z") continue;
      // Trigonometric caches can differ by a binary64 rounding bit.
      expect(after[address]!.t, address).toBe(cell.t);
      if (cell.t === "n") expect(after[address]!.v, address).toBeCloseTo(cell.v as number, 14);
      else expect(after[address]!.v, address).toBe(cell.v);
      if (cell.f) expect(after[address]!.f?.split(" ").join("")).toBe(cell.f.split(" ").join(""));
      expect(after[address]!.F, address).toBe(cell.F);
    }
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});

it("recalculates the uncached reduced workbook and keeps indexed results and dimensions live", async () => {
  const input = await readFile(new URL("./fixtures/if-array.xlsx", import.meta.url));
  const before = read(input, { xlfn: true, sheetStubs: true }).Sheets.Checks!;
  let book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 2).every(cell => cell.value.kind === "blank")).toBe(true);
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const after = read(bytes, { xlfn: true }).Sheets.Checks!;
    for (const [row, value] of [8, 3, 2, 1, 11, 42, "A", 11].entries()) {
      const address = `C${row + 1}`;
      expect(after[address]).toMatchObject({ f: before[address]!.f, F: address,
        t: row === 5 ? "e" : typeof value === "string" ? "s" : "n", v: value });
    }
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});

it("recalculates broadcast range branches after input edits and preserves selected cell types", async () => {
  const sheet = utils.aoa_to_sheet([[true, null, 1, "A", true, "B"], [false], [true]]);
  utils.sheet_set_array_formula(sheet, "H1:I3", "IF(A1:A3,C1:D1,E1:F1)");
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const amount of [1, 7]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 2 ? { ...cell, value: { kind: "number" as const, value: amount } } : cell) })) };
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes).Sheets.S!;
    for (const row of [1, 3]) {
      expect(saved[`H${row}`]).toMatchObject({ t: "n", v: amount, F: "H1:I3" });
      expect(saved[`I${row}`]).toMatchObject({ t: "s", v: "A", F: "H1:I3" });
    }
    expect(saved.H2).toMatchObject({ t: "b", v: true, F: "H1:I3" });
    expect(saved.I2).toMatchObject({ t: "s", v: "B", F: "H1:I3" });
    expect(saved.H1!.f).toBe("IF(A1:A3,C1:D1,E1:F1)");
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});

it("retains native IF array evaluation before exporting its standard XLSX identity", async () => {
  const book = { sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{
    id: "a", kind: "array" as const, expression: "=IF({TRUE,FALSE},{1;2},0)",
    range: { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 }
  }] }] };
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const sheet = read(bytes, { xlfn: true }).Sheets.S!;
  expect(sheet.A1).toMatchObject({ f: "IF({TRUE,FALSE},{1;2},0)", F: "A1:B2", t: "e", v: 15 });
  const restored = recalculateWorkbook(await readXlsx(bytes, context), context, true);
  // The imported standard function uses Excel broadcasting, without changing
  // the source evaluator or the native cache written above.
  expect(restored.sheets[0]!.cells.map(cell => cell.value))
    .toEqual([1, 0, 2, 0].map(value => ({ kind: "number", value })));
});
