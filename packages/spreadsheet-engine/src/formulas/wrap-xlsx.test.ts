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

it("matches every cached cell in the independent Excel WRAPCOLS/WRAPROWS workbook", async () => {
  const input = await readFile(new URL("./fixtures/wrapcols-rows.xlsx", import.meta.url));
  const before = read(input, { xlfn: true });
  const book = await readXlsx(input, context);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const after = read(bytes, { xlfn: true });
  for (const name of before.SheetNames) for (const [address, cell] of Object.entries(before.Sheets[name]!)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    const saved = after.Sheets[name]![address];
    expect(saved, `${name}!${address}`).toMatchObject({ t: cell.t, v: cell.v });
    if (cell.f) expect(saved!.f).toBe(cell.f.split(" ").join(""));
    if (cell.F) {
      const position = utils.decode_cell(address);
      const group = calculated.sheets.find(sheet => sheet.name === name)!.formulaGroups?.find(group =>
        group.range.startRow === position.r && group.range.startColumn === position.c);
      const range = group?.dynamic ? utils.encode_range({
        s: { r: group.range.startRow, c: group.range.startColumn },
        e: { r: group.range.endRow, c: group.range.endColumn }
      }) : cell.F;
      expect(saved!.F).toBe(range);
    }
  }
  const reopened = await readXlsx(bytes, context);
  expect(reopened.sheets.map(s => s.formulaGroups?.map(g => g.range)))
    .toEqual(calculated.sheets.map(s => s.formulaGroups?.map(g => g.range)));
});

it("calculates the reduced uncached formulas and recalculates changed inputs", async () => {
  const input = await readFile(new URL("./fixtures/wrap-reduced.xlsx", import.meta.url));
  let book = await readXlsx(input, context);
  for (const value of [3, 30]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 2 ? { ...cell, value: { kind: "number" as const, value } } : cell) })) };
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output, { xlfn: true }).Sheets.Checks!;
    const expected = [value, value, "pad", 42, 36, 36, 15, value + 3];
    for (const [index, v] of expected.entries()) {
      expect(saved[`G${index + 1}`]).toMatchObject({ t: index === 2 ? "s" : index >= 3 && index <= 6 ? "e" : "n", v });
      expect(saved[`G${index + 1}`]!.f).toContain("_xlfn.WRAP");
    }
    book = await readXlsx(output, context);
  }
});

it("refreshes spilled typed cells and dependent totals after a second import", async () => {
  const sheet = utils.aoa_to_sheet([[10, true, "text", null, 3]]);
  utils.sheet_set_array_formula(sheet, "A3:B5", '_xlfn.WRAPROWS(A1:E1,2,"pad")');
  utils.sheet_set_array_formula(sheet, "D3:F4", '_xlfn.WRAPCOLS(A1:E1,2,"pad")');
  sheet.H3 = { t: "n", v: 999, f: "SUM(A3:B5)" };
  sheet["!ref"] = "A1:H5";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const value of [10, 20]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value } } : cell) })) };
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output, { xlfn: true }).Sheets.S!;
    for (const addresses of [["A3", "B3", "A4", "B4", "A5", "B5"], ["D3", "D4", "E3", "E4", "F3", "F4"]]) {
      const values = [{ t: "n", v: value }, { t: "b", v: true }, { t: "s", v: "text" }, { t: "n", v: 0 }, { t: "n", v: 3 }, { t: "s", v: "pad" }];
      for (const [index, address] of addresses.entries()) expect(saved[address]).toMatchObject(values[index]!);
    }
    expect(saved.H3).toMatchObject({ t: "n", v: value + 3, f: "SUM(A3:B5)" });
    expect(saved.A3).toMatchObject({ f: '_xlfn.WRAPROWS(A1:E1,2,"pad")', F: "A3:B5" });
    expect(saved.D3).toMatchObject({ f: '_xlfn.WRAPCOLS(A1:E1,2,"pad")', F: "D3:F4" });
    expect(saved.B1).toMatchObject({ t: "b", v: true });
    expect(saved.C1).toMatchObject({ t: "s", v: "text" });
    book = await readXlsx(output, context);
  }
});
