import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["TIME(3.1,20.7,0.9)", 12000 / 86400],
  ["TIME(3.9,0,0)", 3 / 24],
  ["TIME(0,20.9,0)", 20 / 1440],
  ["TIME(0,0,0.9)", 0],
  ["TIME(0,0,59.9)", 59 / 86400],
  ["TIME(25.9,61.9,61.9)", 7321 / 86400],
  ["TIME(12.9,-2.9,10.9)", 43090 / 86400],
  ["TIME(12.9,0,-110.9)", 43090 / 86400],
  ["TIME(-1.9,120.9,10.9)", 3610 / 86400],
  ["TIME(-0.9,-0.9,-0.9)", 0],
  ["TIME(1.9,-60.9,0)", 0],
  ['TIME("3.1","20.7","0.9")', 12000 / 86400],
  ["ODF.TIME(3.1,20.7,0.9)", 12402.9 / 86400]
] as const)("calculates %s as %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 14) });
});
