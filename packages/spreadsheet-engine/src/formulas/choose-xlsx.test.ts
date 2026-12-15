import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves CHOOSE Boolean indices and index errors with typed caches and live formulas", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ['CHOOSE(TRUE,"first","second")', "s", "first"],
    ['CHOOSE(A5,"first")', "e", 7], // #DIV/0!
    ['CHOOSE(1.9,"first","second")', "s", "first"],
    ['CHOOSE(2,"first","second")', "s", "second"],
    ['CHOOSE(FALSE,"first")', "e", 15], // #VALUE!
    ['CHOOSE(A1,"first",1/0)', "s", "first"],
    ['CHOOSE(A2,"first")', "e", 15],
    ['CHOOSE(TRUE,"first",B8)', "s", "first"],
    ['CHOOSE(2,B9,"second")', "s", "second"],
    ['CHOOSE(NA(),"first")', "e", 42],
    ['CHOOSE(TRUE,1/0,"second")', "e", 7],
    ['CHOOSE(A4,"first")', "e", 15],
    ['CHOOSE(3,"first","second")', "e", 15]
  ] as const;
  const sheet = utils.aoa_to_sheet([[true], [false], [1], ["1"]]);
  sheet.A5 = { t: "n", f: "1/0" };
  for (let row = 0; row < cases.length; row++) sheet[`B${row + 1}`] = { t: "n", f: cases[row]![0] };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const original = structuredClone(book);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  expect(after.A5).toMatchObject({ f: "1/0", t: "e", v: 7 });
  for (let row = 0; row < cases.length; row++) {
    const [f, t, v] = cases[row]!;
    expect(after[`B${row + 1}`]).toMatchObject({ f, t, v });
  }
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});

// Scalar results independently checked with Gnumeric 1.12.56 and LibreOffice 24.2.7.2.
it("materializes selected CHOOSE omissions across repeated XLSX recalculation", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["CHOOSE(1,,7)", "n", 0],
    ["CHOOSE(2,7,)", "n", 0],
    ["CHOOSE(TRUE,,7)", "n", 0],
    ["CHOOSE(1.9,,7)", "n", 0],
    ["CHOOSE(1,,)", "n", 0],
    ['CHOOSE(1,"",7)', "s", ""],
    ["CHOOSE(2,,7)", "n", 7],
    ["CHOOSE(1,0,7)", "n", 0],
    ["CHOOSE(FALSE,,7)", "e", 15],
    ["CHOOSE(NA(),,7)", "e", 42],
    ["CHOOSE(1,,1/0)", "n", 0],
    ["CHOOSE(1,F1,7)", "n", 0],
    ["CHOOSE(1,G1,7)", "s", ""],
    ["CHOOSE(3,7,)", "e", 15]
  ] as const;
  const sheet = utils.aoa_to_sheet([]);
  sheet.G1 = { t: "s", v: "" };
  sheet.H1 = { t: "s", v: "unchanged" };
  for (const [index, [formula]] of cases.entries()) {
    const row = index + 1;
    sheet[`A${row}`] = { t: "n", f: formula };
    sheet[`B${row}`] = { t: "n", f: `COUNT(A${row})` };
    sheet[`C${row}`] = { t: "n", f: `ISBLANK(A${row})` };
    sheet[`D${row}`] = { t: "n", f: `A${row}+1` };
  }
  sheet["!ref"] = `A1:H${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(cases.length * 4);
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(output).Sheets.Checks!;
    for (const [index, [f, t, v]] of cases.entries()) {
      const row = index + 1;
      expect(saved[`A${row}`], f).toMatchObject({ f, t, v });
      expect(saved[`B${row}`]).toMatchObject({ f: `COUNT(A${row})`, t: "n", v: t === "n" ? 1 : 0 });
      expect(saved[`C${row}`]).toMatchObject({ f: `ISBLANK(A${row})`, t: "b", v: false });
      if (typeof v === "number") expect(saved[`D${row}`]).toMatchObject({
        f: `A${row}+1`, t, v: t === "n" ? v + 1 : v
      });
    }
    expect(saved.F1).toBeUndefined();
    for (const address of ["G1", "H1"]) expect(saved[address]).toMatchObject(sheet[address]!);
    book = await readXlsx(output, context);
  }
});
