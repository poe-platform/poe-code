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

// Excel for Mac 16.114.1: https://github.com/ironcalc/IronCalc/pull/1725
// CONVERT_TEMP!B6 in its independently captured workbook caches 726.85.
const numericCases = [
  ['CONVERT(1,"kK","C")', 726.85],
  ['CONVERT(1000,"K","kK")', 1],
  ['CONVERT(1,"kK","K")', 1000],
  ['CONVERT(0,"C","kK")', 0.27315],
  ['CONVERT(68,"F","C")', 20],
  ['CONVERT(273.15,"K","C")', 0],
  ['CONVERT(273150,"mK","C")', 0],
  ['CONVERT(0,"C","mK")', 273150],
  ['CONVERT(1,"kK","mK")', 1000000],
  ['CONVERT(1,"MK","kK")', 1000],
  ['CONVERT(1000000,"uK","K")', 1],
  ['CONVERT(1,"eK","K")', 10],
  ['CONVERT(0.27315,"kK","F")', 32],
  ['CONVERT(32,"F","kK")', 0.27315],
  ['CONVERT(0,"kK","C")', -273.15],
  ['CONVERT(-273.15,"C","kK")', 0],
  ['CONVERT(1.2345,"kK","kK")', 1.2345],
  ['CONVERT(1,"kg","g")', 1000],
  ['CONVERT(1,"in","m")', 0.0254],
  ['_xlfngnumeric.CONVERT(68,"F","C")', 20],
  ['_xlfngnumeric.CONVERT(273.15,"K","C")', 0]
] as const;
const invalidCases = [
  'CONVERT(1,"kC","K")', 'CONVERT(1,"K","kC")',
  'CONVERT(1,"kF","K")', 'CONVERT(1,"K","kF")',
  'CONVERT(1,"KiK","K")', 'CONVERT(1,"K","KiK")',
  'CONVERT(1,"kK","m")', 'CONVERT(1,"m","kK")',
  'CONVERT(1,"Mlbm","g")', 'CONVERT(1,"g","Mlbm")',
  'CONVERT(1,"kin","m")', 'CONVERT(1,"m","kin")',
  '_xlfngnumeric.CONVERT(1,"kK","C")', '_xlfngnumeric.CONVERT(0,"C","kK")'
];

it.each(["2006", "2008"] as const)("preserves Excel Kelvin prefixes, live formulas and typed caches in XLSX %s", async version => {
  const cases = [
    ...numericCases.map(([f, v]) => ({ f, t: "n", v: expect.closeTo(v, 8) })),
    ...invalidCases.map(f => ({ f, t: "e", v: 42 })), // #N/A
    { f: 'CONVERT(-1,"kK","K")', t: "e", v: 36 }, // #NUM!
    { f: 'CONVERT(A1,B1,C1)', t: "n", v: 726.85 },
    { f: 'D1+273.15', t: "n", v: 1000 }
  ];
  const sheet = utils.aoa_to_sheet([[1, "kK", "C"]]);
  cases.forEach(({ f }, row) => { sheet[`D${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:D${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const imported = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(imported).toHaveLength(cases.length);
  for (const cell of imported) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    cases.forEach((expected, row) => { expect(saved[`D${row + 1}`]).toMatchObject(expected); });
    book = await readXlsx(bytes, context);
    for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) {
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.formulaDirty).toBe(false);
    }
  }
});
