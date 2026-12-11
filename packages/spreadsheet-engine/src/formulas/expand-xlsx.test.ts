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

// Original Excel caches from IronCalc; see fixtures/expand-NOTICE.md.
it("recalculates all 34 public EXPAND spill cells and preserves live formulas and bounds", async () => {
  const input = await readFile(new URL("./fixtures/expand.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  let book = await readXlsx(input, context);
  for (const value of [1, 42]) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 4 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
    let spilled = 0;
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!") || cell.t === "z") continue;
      expect(after[address], address).toMatchObject({ t: cell.t, v: ["A5", "E5", "I5"].includes(address) ? value : cell.v });
      if (cell.f) expect(after[address]!.f).toBe(cell.f);
      if (cell.F) { expect(after[address]!.F).toBe(cell.F); spilled++; }
    }
    expect(spilled).toBe(34);
    book = await readXlsx(bytes, context);
  }
});

it("recalculates the six uncached reduced formulas with typed errors and unchanged inputs", async () => {
  const input = await readFile(new URL("./fixtures/expand-reduced.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(6);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const after = read(bytes, { xlfn: true }).Sheets.Checks!;
  for (const [row, expected] of [
    { t: "s", v: "pad" }, { t: "e", v: 42 }, { t: "n", v: 4 },
    { t: "n", v: 5 }, { t: "n", v: 3 }, { t: "e", v: 15 }
  ].entries()) {
    expect(after[`G${row + 1}`]).toMatchObject(expected);
    expect(after[`G${row + 1}`]!.f).toContain("_xlfn.EXPAND(");
  }
  const reimported = await readXlsx(bytes, context);
  expect(reimported.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula)).toEqual(formulas.map(cell => cell.formula));
  for (const { row, column, value } of book.sheets[0]!.cells.filter(cell => cell.column < 3)) {
    expect(reimported.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({ value });
  }
});

it("keeps source types, zeroes source blanks, and uses a typed pad across recalculations", async () => {
  const sheet = utils.aoa_to_sheet([[true, "text", 3], [4, null, 6], [false]]);
  utils.sheet_set_array_formula(sheet, "E1:H3", "_xlfn.EXPAND(A1:C2,3,4,A3)");
  for (const column of ["E", "F", "G", "H"]) for (let row = 1; row <= 3; row++) Object.assign(sheet[`${column}${row}`]!, { t: "n", v: 999 });
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const pad of [false, true]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 2 && cell.column === 0 ? { ...cell, value: { kind: "boolean" as const, value: pad } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const after = read(bytes, { xlfn: true }).Sheets.S!;
    expect(after.E1).toMatchObject({ t: "b", v: true, f: "_xlfn.EXPAND(A1:C2,3,4,A3)", F: "E1:H3" });
    expect(after.F1).toMatchObject({ t: "s", v: "text" });
    expect(after.G1).toMatchObject({ t: "n", v: 3 });
    expect(after.E2).toMatchObject({ t: "n", v: 4 });
    expect(after.F2).toMatchObject({ t: "n", v: 0 });
    expect(after.G2).toMatchObject({ t: "n", v: 6 });
    for (const address of ["H1", "H2", "E3", "F3", "G3", "H3"]) expect(after[address]).toMatchObject({ t: "b", v: pad, F: "E1:H3" });
    expect(after.A1).toMatchObject({ t: "b", v: true });
    expect(after.B1).toMatchObject({ t: "s", v: "text" });
    book = await readXlsx(bytes, context);
  }
});
