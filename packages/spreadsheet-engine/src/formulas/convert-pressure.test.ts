import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
};

// Microsoft documents p = Pa and at = atm in either argument:
// https://support.microsoft.com/en-us/office/convert-function-d785bef1-808e-4aac-bdcd-666c810f9af2
// Independent Excel caches: Pressure!C3/G3 and C5/G5 in
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/ENGINEERING/CONVERT.xlsx
const numericCases = [
  ['CONVERT(1,"p","Pa")', 1],
  ['CONVERT(1,"Pa","p")', 1],
  ['CONVERT(1,"at","atm")', 1],
  ['CONVERT(1,"atm","at")', 1],
  ['CONVERT(5,"p","Pa")', 5],
  ['CONVERT(5,"atm","at")', 5],
  ['CONVERT(1,"Pa","Pa")', 1],
  ['CONVERT(1,"atm","atm")', 1],
  ['CONVERT(1000,"Pa","kPa")', 1],
  ['CONVERT(1,"kPa","Pa")', 1000],
  ['CONVERT(1,"s","sec")', 1],
  ['CONVERT(1,"d","s")', 86400],
  ['CONVERT(1,"kK","C")', 726.85],
  ['CONVERT(1000,"p","kPa")', 1],
  ['CONVERT(1,"kPa","p")', 1000],
  ['CONVERT(1,"at","Pa")/CONVERT(1,"atm","Pa")', 1],
  ['CONVERT(1,"Pa","at")/CONVERT(1,"Pa","atm")', 1],
  ['CONVERT(A1,B1,C1)', 5],
  ['D1+D2', 2],
  ['_xlfngnumeric.CONVERT(1,"atm","atm")', 1]
] as const;
const invalidCases = [
  'CONVERT(1,"P","Pa")', 'CONVERT(1,"Pa","P")',
  'CONVERT(1,"AT","atm")', 'CONVERT(1,"atm","AT")',
  'CONVERT(1,"kp","Pa")', 'CONVERT(1,"Pa","kp")',
  'CONVERT(1,"kat","atm")', 'CONVERT(1,"atm","kat")',
  'CONVERT(1,"p","m")', 'CONVERT(1,"m","at")',
  'CONVERT(1,"Mlbm","g")', 'CONVERT(1,"m","kin")',
  '_xlfngnumeric.CONVERT(1,"p","Pa")', '_xlfngnumeric.CONVERT(1,"Pa","p")',
  '_xlfngnumeric.CONVERT(1,"at","atm")', '_xlfngnumeric.CONVERT(1,"atm","at")'
];

it("recalculates Excel pressure aliases into typed XLSX caches while retaining live formulas", async () => {
  const cases = [
    ...numericCases.map(([f, v]) => ({ f, t: "n", v: expect.closeTo(v, 8) })),
    ...invalidCases.map(f => ({ f, t: "e", v: 42 })), // #N/A
    ...['CONVERT(1/0,"p","Pa")', 'CONVERT(1,1/0,"at")', 'CONVERT(1,"at",1/0)']
      .map(f => ({ f, t: "e", v: 7 })) // #DIV/0!
  ];
  const sheet = utils.aoa_to_sheet([[5, "p", "Pa"]]);
  cases.forEach(({ f }, row) => { sheet[`D${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:D${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Pressure");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const imported = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(imported).toHaveLength(cases.length);
  for (const cell of imported) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Pressure!;
    cases.forEach((expected, row) => { expect(saved[`D${row + 1}`], expected.f).toMatchObject(expected); });
    book = await readXlsx(bytes, context);
    const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
    expect(formulas).toHaveLength(cases.length);
    for (const cell of formulas) {
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.formulaDirty).toBe(false);
    }
  }
});
