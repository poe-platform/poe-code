import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
};

// Excel's independent CONVERT workbook rejects prefixed imperial units.
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/ENGINEERING/CONVERT.xlsx
it.each([
  ['CONVERT(1,"Mlbm","g")', { kind: "error", value: "#N/A" }],
  ['CONVERT(1,"g","Mlbm")', { kind: "error", value: "#N/A" }],
  ['CONVERT(1,"kin","m")', { kind: "error", value: "#N/A" }],
  ['CONVERT(1,"m","kin")', { kind: "error", value: "#N/A" }],
  ['CONVERT(1,"Min","m")', { kind: "error", value: "#N/A" }],
  ['CONVERT(1,"m","Min")', { kind: "error", value: "#N/A" }],
  ['CONVERT(1000,"mm","m")', { kind: "number", value: 1 }],
  ['CONVERT(1,"m","mm")', { kind: "number", value: 1000 }],
  ['CONVERT(1,"lbm","g")', { kind: "number", value: expect.closeTo(453.59237, 8) }],
  ['CONVERT(453.59237,"g","lbm")', { kind: "number", value: expect.closeTo(1, 8) }],
  ['CONVERT(1,"in","m")', { kind: "number", value: 0.0254 }],
  ['CONVERT(0.0254,"m","in")', { kind: "number", value: expect.closeTo(1, 8) }],
  ['CONVERT(1,"kg","g")', { kind: "number", value: 1000 }],
  ['CONVERT(1,"Mu","u")', { kind: "number", value: expect.closeTo(1000000, 8) }],
  ['CONVERT(1,"Mang","ang")', { kind: "number", value: 1000000 }],
  ['CONVERT(1,"Mly","ly")', { kind: "number", value: expect.closeTo(1000000, 8) }],
  ['CONVERT(1,"Mpc","pc")', { kind: "number", value: expect.closeTo(1000000, 8) }],
  ['CONVERT(1,"Mparsec","parsec")', { kind: "number", value: expect.closeTo(1000000, 8) }],
  ['CONVERT(10000,"cm2","m2")', { kind: "number", value: 1 }],
  ['CONVERT(1,"m^2","cm^2")', { kind: "number", value: 10000 }],
  ['CONVERT(1000,"cm3","l")', { kind: "number", value: expect.closeTo(1, 8) }],
  ['CONVERT(1,"l","cm^3")', { kind: "number", value: expect.closeTo(1000, 8) }],
  ['CONVERT(1,"Mibyte","byte")', { kind: "number", value: 1048576 }],
  ['CONVERT(1048576,"byte","Mibyte")', { kind: "number", value: 1 }]
] as const)("saves the correct CONVERT cache for %s", async (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Report", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(expected);
  const saved = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  expect(saved.sheets[0]!.cells[0]).toMatchObject({
    formula: `=${formula.replace("CONVERT", "convert")}`, value: expected, cachedResult: expected, formulaDirty: false
  });
});
