import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ['CONVERT(1000,"cm3","l")', 1],
  ['CONVERT(1000,"cm^3","l")', 1],
  ['CONVERT(1,"l","cm3")', 1000],
  ['CONVERT(1,"l","cm^3")', 1000],
  ['CONVERT(10000,"cm2","m2")', 1],
  ['CONVERT(10000,"cm^2","m^2")', 1],
  ['CONVERT(1,"m2","cm2")', 10000],
  ['CONVERT(1,"m^2","cm^2")', 10000],
  ['CONVERT(1,"km2","m2")', 1000000],
  ['CONVERT(1,"km^3","m^3")', 1000000000],
  ['CONVERT(1,"cm2","mm^2")', 100],
  ['CONVERT(1,"cm^3","mm3")', 1000],
  ['CONVERT(1,"ml","cm3")', 1],
  ['CONVERT(1,"cm^3","ml")', 1],
  ['CONVERT(1000,"ml","l")', 1],
  ['CONVERT(1,"kl","l")', 1000],
  ['CONVERT(1,"har","m2")', 10000],
  ['CONVERT(1,"ha","m2")', 10000],
  ['CONVERT(100,"cm","m")', 1],
  ['CONVERT(1,"kg","g")', 1000]
] as const)("applies dimensional prefixes in %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 8) });
});
