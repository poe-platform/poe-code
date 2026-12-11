import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["XNPV(.1,{-20;8;8;8;8;8},{-100;1;2;3;4;5})", "#NUM!"],
  ["XIRR({-20;8;8;8;8;8},{-100;1;2;3;4;5})", "#NUM!"],
  ["XNPV(.1,{-100;110},{-1;364})", "#NUM!"],
  ["XIRR({-100;110},{-1;364})", "#NUM!"],
  ["XNPV(.1,{-100;110},{0;-1})", "#NUM!"],
  ["XIRR({-100;110},{0;-1})", "#NUM!"],
  ["XNPV(.1,{-100;110},{0;365})", 0],
  ["XIRR({-100;110},{0;365})", .1],
  ["XNPV(.1,{-1000000;1100000},{45659;45658})", "#NUM!"],
  ["XNPV(.1,{-1000000;1100000},{45659.25;45658.75})", "#NUM!"],
  ["ROUND(XNPV(.1,{-1000000;1100000},{45658.75;46023.25}),2)", 0],
  ["ROUND(XNPV(.1,{-1000000;1100000},{45658.25;46023.75}),2)", 0],
  ["XNPV(.1,{-100;110},{45658.75;45658.25})", 10],
  ["XNPV(.1,{-100;110;10},{45658;46023;45659})", 10 / 1.1 ** (1 / 365)],
  ["XNPV(.1,{-100;110},{45658;46023})", 0],
  ["XIRR({-100;110},{45658;46023})", .1],
  ["XIRR({-100;110},{45659;45658})", "#VALUE!"],
  ["XIRR({-100;110},{45659.25;45658.75})", "#VALUE!"]
] as const)("uses calendar dates for %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "number", value: 999 } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 8) }
    : { kind: "error", value: expected });
});
