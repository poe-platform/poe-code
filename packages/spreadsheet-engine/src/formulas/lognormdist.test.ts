import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["LOGNORMDIST(0.5,LN(0.5),0.4)", { kind: "number", value: 0.5 }],
  ["LOGNORMDIST(1,0,0.4)", { kind: "number", value: 0.5 }],
  ["LOGNORMDIST(EXP(1),1,0.4)", { kind: "number", value: 0.5 }],
  ...["0,-1,0.4", "-1,-1,0.4", "0.5,-1,0", "0.5,-1,-0.4"].map(args =>
    [`LOGNORMDIST(${args})`, { kind: "error", value: "#NUM!" }] as const)
] as const)("evaluates %s with valid log-mean and domain checks", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
    row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" }
  }] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(expected);
});
