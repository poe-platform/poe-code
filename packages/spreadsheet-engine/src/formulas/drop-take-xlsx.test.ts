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

// Original Excel caches from IronCalc; see fixtures/ironcalc-drop-take-NOTICE.md.
it("matches all public DROP/TAKE arrays, including two-dimensional slices and empty results", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-drop-take.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  const imported = await readXlsx(input, context);
  expect(imported.sheets[0]!.formulaGroups).toHaveLength(14);
  const calculated = recalculateWorkbook(imported, context, true);
  expect(calculated.sheets[0]!.formulaGroups).toEqual(imported.sheets[0]!.formulaGroups);
  for (const column of [2, 4, 5, 8, 11]) {
    expect(calculated.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === column)!.value)
      .toEqual({ kind: "error", value: "#CALC!" });
  }
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    // Excel's original rich-value metadata represents #CALC! with a #VALUE! cache.
    if (["C2", "E2", "F2", "I2", "L2"].includes(address)) expect(after[address]!.t).toBe("e");
    else expect(after[address], address).toMatchObject({ t: cell.t, v: cell.v });
    if (cell.f) expect(after[address]!.f?.split(" ").join("")).toBe(cell.f.split(" ").join(""));
    if (cell.F) expect(after[address]!.F).toBe(cell.F);
  }
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  for (const cell of calculated.sheets[0]!.cells) {
    expect(restored.sheets[0]!.cells.find(saved => saved.row === cell.row && saved.column === cell.column)?.value)
      .toEqual(cell.value);
  }
});

it("recalculates the uncached reduced workbook and preserves live scalar consumers", async () => {
  const input = await readFile(new URL("./fixtures/drop-take.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Checks!;
  const calculated = recalculateWorkbook(await readXlsx(input, context), context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const restored = await readXlsx(bytes, context);
  const expected = [6, 8, 2, 9, "#CALC!", "#CALC!", 40];
  for (const [row, value] of expected.entries()) {
    expect(restored.sheets[0]!.cells.find(cell => cell.column === 6 && cell.row === row)!.value)
      .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  }
  const after = read(bytes, { xlfn: true }).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});

it("preserves input and output types, array metadata and dependent totals after editing and reloading", async () => {
  const sheet = utils.aoa_to_sheet([[1, true, "text"], [4, null, 6], [7, 8, 9]]);
  utils.sheet_set_array_formula(sheet, "E1:G2", "_xlfn.DROP(A1:C3,1)");
  utils.sheet_set_array_formula(sheet, "I1:K2", "_xlfn.TAKE(A1:C3,2)");
  for (const column of ["E", "F", "G", "I", "J", "K"]) {
    for (const row of [1, 2]) Object.assign(sheet[`${column}${row}`]!, { t: "n", v: 999 });
  }
  sheet.M1 = { t: "n", v: 999, f: "SUM(E1:G2)" };
  sheet["!ref"] = "A1:M3";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const amount of [6, 60]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 1 && cell.column === 2 ? { ...cell, value: { kind: "number" as const, value: amount } } : cell) })) };
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    for (const [range, expected] of [["E1:G2", [[4, 0, amount], [7, 8, 9]]], ["I1:K2", [[1, true, "text"], [4, 0, amount]]]] as const) {
      const bounds = utils.decode_range(range);
      for (const [row, values] of expected.entries()) for (const [column, value] of values.entries()) {
        const address = utils.encode_cell({ r: bounds.s.r + row, c: bounds.s.c + column });
        expect(saved[address], address).toMatchObject({ t: typeof value === "boolean" ? "b" : typeof value === "string" ? "s" : "n", v: value, F: range });
      }
    }
    expect(saved.E1!.f).toBe("_xlfn.DROP(A1:C3,1)");
    expect(saved.I1!.f).toBe("_xlfn.TAKE(A1:C3,2)");
    expect(saved.M1).toMatchObject({ t: "n", v: 28 + amount, f: "SUM(E1:G2)" });
    expect(saved.B1).toMatchObject({ t: "b", v: true });
    expect(saved.C1).toMatchObject({ t: "s", v: "text" });
    expect(saved.C2).toMatchObject({ t: "n", v: amount });
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});
