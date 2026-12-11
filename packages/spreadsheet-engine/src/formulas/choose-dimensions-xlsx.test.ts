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

it("recalculates every cell of the public Excel selection matrices, including changed inputs", async () => {
  const input = await readFile(new URL("./fixtures/choose-dimensions.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  let book = await readXlsx(input, context);
  expect(book.sheets[0]!.formulaGroups).toHaveLength(3);
  for (const changed of [false, true]) {
    if (changed) book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: 101 } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!") || cell.t === "z") continue;
      const value = changed && ["A1", "A9", "D9", "A18", "A19"].includes(address) ? 101 : cell.v;
      expect(after[address], address).toMatchObject({ t: cell.t, v: value });
      if (cell.f) expect(after[address]!.f).toBe(cell.f);
      if (cell.F) expect(after[address]!.F).toBe(cell.F);
    }
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toHaveLength(3);
  }
});

it("preserves typed inputs, selection caches, errors and live scalar consumers", async () => {
  const sheet = utils.aoa_to_sheet([[1, 2, 3], [4, null, 6], [7, 8, 9], [true, "text"]]);
  sheet.C4 = { t: "e", v: 7 };
  const cases: [string, string, number][] = [
    ["INDEX(_xlfn.CHOOSECOLS(A1:C3,3,1,3),2,3)", "n", 6],
    ["SUM(_xlfn.CHOOSECOLS(A1:C3,3,1,3))", "n", 48],
    ["INDEX(_xlfn.CHOOSECOLS(A1:C3,-1,-2),3,2)", "n", 8],
    ["INDEX(_xlfn.CHOOSEROWS(A1:C3,3,1,3),2,2)", "n", 2],
    ["SUM(_xlfn.CHOOSEROWS(A1:C3,3,1,3))", "n", 54],
    ["_xlfn.CHOOSECOLS(A1:C3,0)", "e", 15],
    ["_xlfn.CHOOSEROWS(A1:C3,4)", "e", 15]
  ];
  cases.forEach(([f], index) => { sheet[`G${index + 1}`] = { t: "n", f }; });
  utils.sheet_set_array_formula(sheet, "I1:K4", "_xlfn.CHOOSECOLS(A1:C4,3,1,2)");
  utils.sheet_set_array_formula(sheet, "M1:O2", "_xlfn.CHOOSEROWS(A1:C4,4,2)");
  sheet["!ref"] = "A1:O7";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    cases.forEach(([f, t, v], index) => expect(saved[`G${index + 1}`]).toMatchObject({ f, t, v }));
    for (const address of ["A4", "J4", "M1"]) expect(saved[address]).toMatchObject({ t: "b", v: true });
    for (const address of ["B4", "K4", "N1"]) expect(saved[address]).toMatchObject({ t: "s", v: "text" });
    for (const address of ["C4", "I4", "O1"]) expect(saved[address]).toMatchObject({ t: "e", v: 7 });
    for (const address of ["K2", "N2"]) expect(saved[address]).toMatchObject({ t: "n", v: 0 });
    expect(saved.B2?.v).toBeUndefined();
    expect(saved.I1).toMatchObject({ f: "_xlfn.CHOOSECOLS(A1:C4,3,1,2)", F: "I1:K4" });
    expect(saved.M1).toMatchObject({ f: "_xlfn.CHOOSEROWS(A1:C4,4,2)", F: "M1:O2" });
    book = await readXlsx(bytes, context);
  }
});
