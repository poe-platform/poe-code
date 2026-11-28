import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["ROUNDDOWN(1-0.9,1)", 0.1],
  ["ROUNDDOWN(0.9-1,1)", -0.1],
  ["ROUNDDOWN((1-0.9)*10,0)", 1],
  ["ROUNDDOWN((1-0.9)*1000,-1)", 100],
  ["ROUNDDOWN((0.9-1)*1000,-1)", -100],
  ["ROUNDDOWN((1-0.9)/100,3)", 0.001],
  ["ROUNDDOWN(0.0999999999999,1)", 0],
  ["ROUNDDOWN(-0.0999999999999,1)", 0],
  ["ROUNDDOWN(0.19,1)", 0.1],
  ["ROUNDDOWN(-0.19,1)", -0.1],
  ["ROUNDDOWN(123456789012345.5,0)", 123456789012345],
  ["ROUNDDOWN(1234567890123456,0)", 1234567890123456],
  ["ROUNDDOWN(0,1)", 0],
  ["ROUNDDOWN(1e308,2)", 1e308],
  ["ROUNDDOWN(1e-300,300)", 1e-300],
  ["ROUNDDOWN(1e-310,0)", 0],
  ["ROUND(1-0.9,1)", 0.1],
  ["ROUNDUP(1-0.9,1)", 0.1],
  ["TRUNC(1-0.9,1)", 0]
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
