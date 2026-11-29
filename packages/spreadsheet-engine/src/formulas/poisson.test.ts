import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

// At mean zero, all probability is concentrated at zero events.
it.each([
  ["0,0,FALSE", 1],
  ["0,0,TRUE", 1],
  ["1,0,FALSE", 0],
  ["1,0,TRUE", 1],
  ["0.5,0,FALSE", 1],
  ["1.5,0,FALSE", 0],
  ["-1,0,FALSE", "#NUM!"],
  ["-1,0,TRUE", "#NUM!"],
  ["0,-1,FALSE", "#NUM!"],
  ["0,-1,TRUE", "#NUM!"]
] as const)("evaluates (%s)", (args, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
    row: 0, column: 0, formula: `=POISSON(${args})`, value: { kind: "blank" }
  }] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expected }
    : { kind: "error", value: expected });
});
