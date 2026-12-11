import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

// Excel documents d/day and s/sec as interchangeable time units.
it.each([
  ['CONVERT(1,"hr","s")', 3600],
  ['CONVERT(1,"d","sec")', 86400],
  ['CONVERT(60,"s","mn")', 1],
  ['CONVERT(86400,"sec","d")', 1],
  ['CONVERT(1,"d","s")', 86400],
  ['CONVERT(86400,"s","d")', 1],
  ['CONVERT(1,"hr","sec")', 3600],
  ['CONVERT(1,"day","sec")', 86400],
  ['CONVERT(1,"day","d")', 1],
  ['CONVERT(1,"d","day")', 1],
  ['CONVERT(1,"sec","s")', 1],
  ['CONVERT(1,"s","sec")', 1],
  ['CONVERT(60,"sec","min")', 1],
  ['CONVERT(0,"s","d")', 0],
  ['CONVERT(-1,"d","s")', -86400]
] as const)("converts Excel time units in %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Time", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "number", value: -999 } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!).toMatchObject({
    formula: `=${formula}`, value: { kind: "number", value: expect.closeTo(expected, 8) }
  });
});
