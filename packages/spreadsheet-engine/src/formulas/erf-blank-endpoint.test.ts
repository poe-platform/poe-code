import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["ERF(0.5,B1)", -0.5204998778130465],
  ["ERF(0.5,0)", -0.5204998778130465],
  ["ERF(0.5)", 0.5204998778130465],
  ["ERF(0.5,)", 0.5204998778130465],
  ['ERF(0.5,"0")', -0.5204998778130465],
  ['ERF(0.5,"bad")', "#VALUE!"],
  ["ERF(0.5,1/0)", "#DIV/0!"],
  ["ROUND(1.25,B1)", 1],
  ["TRUNC(1.25,B1)", 1]
] as const)("preserves supplied and omitted arguments in %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
    row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" }
  }] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) }
    : { kind: "error", value: expected });
});
