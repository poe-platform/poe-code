import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["ROUND(1.05*(0.0284+0.0046)-0.0284,4)", 0.0063],
  ["ROUND(-(1.05*(0.0284+0.0046)-0.0284),4)", -0.0063],
  ["ROUND((1.05*(0.0284+0.0046)-0.0284)*10000,0)", 63],
  ["ROUND(-(1.05*(0.0284+0.0046)-0.0284)*100000,-1)", -630],
  ["ROUND(0.00624999999999,4)", 0.0062],
  ["ROUND(-0.00624999999999,4)", -0.0062],
  ["ROUND(62.4999999999999,0)", 62],
  ["ROUND(-62.4999999999999,0)", -62],
  ["ROUND(624.999999999999,-1)", 620],
  ["ROUND(-624.999999999999,-1)", -620],
  ["ROUND(0.00625000000001,4)", 0.0063],
  ["ROUND(-0.00625000000001,4)", -0.0063],
  ["ROUND(1.2345,3)", 1.235],
  ["ROUND(-1.2345,3)", -1.235],
  ["ROUND(123456789012345.4,0)", 123456789012345],
  ["ROUND(123456789012345.5,0)", 123456789012346],
  ["ROUND(1234567890123456,0)", 1234567890123456],
  ["ROUND(0,4)", 0],
  ["ROUND(1e308,2)", 1e308],
  ["ROUND(1e-300,300)", 1e-300],
  ["ROUND(1e-310,0)", 0],
  ["ROUNDUP(1.05*(0.0284+0.0046)-0.0284,4)", 0.0063],
  ["ROUNDDOWN(1.05*(0.0284+0.0046)-0.0284,4)", 0.0062],
  ["ROUNDUP(-(1.05*(0.0284+0.0046)-0.0284),4)", -0.0063],
  ["ROUNDDOWN(-(1.05*(0.0284+0.0046)-0.0284),4)", -0.0062],
  ["ROUNDUP(1.2345,3)", 1.235],
  ["ROUNDDOWN(1.2345,3)", 1.234]
] as const)("calculates %s as %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
});
