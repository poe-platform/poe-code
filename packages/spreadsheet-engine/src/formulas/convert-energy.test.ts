import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

// Excel's saved CONVERT reference uses 1.602176487e-19 joules per electron-volt.
// Scale tiny results before comparing so an absolute tolerance cannot hide errors.
it.each([
  ['CONVERT(1,"eV","J")*1e19', 1.602176487],
  ['CONVERT(1e20,"eV","J")', 16.02176487],
  ['CONVERT(1.602176487e-19,"J","eV")', 1],
  ['CONVERT(1,"keV","J")*1e16', 1.602176487],
  ['CONVERT(1.602176487e-16,"J","keV")', 1],
  ['CONVERT(-1e20,"eV","J")', -16.02176487],
  ['CONVERT(0,"eV","J")', 0],
  ['CONVERT(1,"keV","eV")', 1000]
] as const)("converts electron-volt energy with Excel's scale: %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Energy", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "number", value: 0 } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({
    kind: "number", value: expect.closeTo(expected, 12)
  });
});
