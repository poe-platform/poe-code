import { expect, it } from "vitest";
import reference from "./fixtures/time-reference.json" with { type: "json" };
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ...reference,
  ...[
    ["TIME(32767.9,0,0)", 7 / 24],
    ["TIME(0,32767.9,0)", 1087 / 1440],
    ["TIME(0,0,32767.9)", 32767 / 86400],
    ["TIME(32768,0,0)", "#NUM!"],
    ["TIME(0,32768,0)", "#NUM!"],
    ["TIME(0,0,32768)", "#NUM!"],
    ["TIME(32768,-60,0)", "#NUM!"],
    ["TIME(-1,32768,0)", "#NUM!"],
    ["TIME(0,-1,32768)", "#NUM!"],
    ["TIME(12,0,0)", 0.5],
    ["TIME(25,0,0)", 1 / 24],
    ["TIME(0,0,86400)", "#NUM!"],
    ["ODF.TIME(0,0,86400)", 1],
    ["TIME(32768,1/0,0)", "#DIV/0!"]
  ].map(([formula, expected]) => ({ formula, expected }))
])("calculates $formula as $expected", ({ formula, expected }) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Times", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]).toMatchObject({ formula: `=${formula}`, value: {
    kind: typeof expected === "number" ? "number" : "error",
    value: typeof expected === "number" ? expect.closeTo(expected, 12) : expected
  } });
});
