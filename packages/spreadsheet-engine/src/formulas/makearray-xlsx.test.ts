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

// Original Excel caches from IronCalc; see fixtures/ironcalc-makearray-NOTICE.md.
it("recalculates the public MAKEARRAY matrix with serialized LAMBDA parameters", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-makearray.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  const imported = await readXlsx(input, context);
  expect(imported.sheets[0]!.formulaGroups).toHaveLength(1);
  const calculated = recalculateWorkbook(imported, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    expect(after[address], address).toMatchObject({ t: cell.t, v: cell.v, F: "A1:C3" });
  }
  expect(after.A1!.f).toBe(before.A1!.f!.split(" ").join(""));
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  expect(recalculateWorkbook(restored, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(calculated.sheets[0]!.cells.map(cell => cell.value));
});

it("recalculates the uncached reduced workbook and retains all live consumers", async () => {
  const input = await readFile(new URL("./fixtures/makearray.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Checks!;
  const calculated = recalculateWorkbook(await readXlsx(input, context), context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const restored = await readXlsx(bytes, context);
  for (const [row, value] of [6, 3, 3, 36, 36].entries()) {
    expect(restored.sheets[0]!.cells.find(cell => cell.column === 6 && cell.row === row)!.value)
      .toEqual({ kind: "number", value });
  }
  const after = read(bytes, { xlfn: true }).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});

it("preserves non-square arrays, typed results and live dependencies after editing and reimport", async () => {
  const sheet = utils.aoa_to_sheet([[10, true, "text"]]);
  utils.sheet_set_array_formula(sheet, "E1:G2", "_xlfn.MAKEARRAY(2,3,_xlfn.LAMBDA(x,y,x*y+$A$1))");
  utils.sheet_set_array_formula(sheet, "I1:J1", "_xlfn.MAKEARRAY(1,2,_xlfn.LAMBDA(x,y,IF(y=1,$B$1,$C$1)))");
  utils.sheet_set_array_formula(sheet, "I2:J2", "_xlfn.MAKEARRAY(1,2,_xlfn.LAMBDA(x,y,1/(y-1)))");
  for (const address of ["E1", "F1", "G1", "E2", "F2", "G2", "I1", "J1", "I2", "J2"])
    Object.assign(sheet[address]!, { t: "n", v: 999 });
  sheet.L1 = { t: "n", v: 999, f: "SUM(E1:G2)" };
  sheet["!ref"] = "A1:L2";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const amount of [10, 20]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: amount } } : cell) })) };
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    for (let row = 0; row < 2; row++) for (let column = 0; column < 3; column++) {
      const address = utils.encode_cell({ r: row, c: column + 4 });
      expect(saved[address], address).toMatchObject({ t: "n", v: (row + 1) * (column + 1) + amount, F: "E1:G2" });
    }
    expect(saved.E1!.f).toBe(sheet.E1!.f);
    expect(saved.I1).toMatchObject({ t: "b", v: true, F: "I1:J1", f: sheet.I1!.f });
    expect(saved.J1).toMatchObject({ t: "s", v: "text", F: "I1:J1" });
    expect(saved.I2).toMatchObject({ t: "e", v: 7, F: "I2:J2", f: sheet.I2!.f });
    expect(saved.J2).toMatchObject({ t: "n", v: 1, F: "I2:J2" });
    expect(saved.L1).toMatchObject({ t: "n", v: 18 + amount * 6, f: "SUM(E1:G2)" });
    expect(saved.A1).toMatchObject({ t: "n", v: amount });
    expect(saved.B1).toMatchObject({ t: "b", v: true });
    expect(saved.C1).toMatchObject({ t: "s", v: "text" });
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});
