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
it("matches independent Excel trim caches and preserves live arrays through XLSX", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-trimrange.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  const imported = await readXlsx(input, context);
  const calculated = recalculateWorkbook(imported, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z" || address === "K3") continue;
    expect(after[address], address).toMatchObject({ t: cell.t, v: cell.v });
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    if (cell.F) expect(after[address]!.F).toBe(cell.F);
  }
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.formulaGroups).toEqual(imported.sheets[0]!.formulaGroups);
  for (const cell of calculated.sheets[0]!.cells) {
    expect(restored.sheets[0]!.cells.find(saved => saved.row === cell.row && saved.column === cell.column)?.value).toEqual(cell.value);
  }
});
it("recalculates all six reduced checks and the control without formula caches", async () => {
  const input = await readFile(new URL("./fixtures/trimrange.xlsx", import.meta.url));
  const imported = await readXlsx(input, context);
  const calculated = recalculateWorkbook(imported, context, true);
  const restored = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const [row, value] of [3, 3, 3, 1, 2, 0, 3].entries()) {
    expect(restored.sheets[0]!.cells.find(cell => cell.column === 6 && cell.row === row)!.value).toEqual({ kind: "number", value });
  }
  expect(restored.sheets[0]!.formulaGroups).toEqual(imported.sheets[0]!.formulaGroups);
});
it("preserves typed results and recalculates edited inputs after export/reimport", async () => {
  const sheet = utils.aoa_to_sheet([[null], [null, 1, true, "text"], [null], [null, 4, null, 6]]);
  utils.sheet_set_array_formula(sheet, "G1:I3", "_xlfn.TRIMRANGE(A1:E5)");
  for (const column of ["G", "H", "I"]) for (const row of [1, 2, 3]) Object.assign(sheet[`${column}${row}`]!, { t: "n", v: 999 });
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const amount of [6, 60]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 3 && cell.column === 3 ? { ...cell, value: { kind: "number" as const, value: amount } } : cell) })) };
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    for (const [row, values] of [[1, true, "text"], [0, 0, 0], [4, 0, amount]].entries()) for (const [column, value] of values.entries()) {
      const address = utils.encode_cell({ r: row, c: column + 6 });
      expect(saved[address], address).toMatchObject({ t: typeof value === "boolean" ? "b" : typeof value === "string" ? "s" : "n", v: value, F: "G1:I3" });
    }
    expect(saved.G1!.f).toBe("_xlfn.TRIMRANGE(A1:E5)");
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});
