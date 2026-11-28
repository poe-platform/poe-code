import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["0,4,12", 0], ["4,0,12", 0], ["4,12,0", 0],
  ["0,0", 0], ["0", 0], ["0.5,4", 0], ["4,12", 12],
  ["{4,0,12}", 0], ["0,-4", "#NUM!"], ["-4,0", "#NUM!"],
  ["0,1/0", "#DIV/0!"]
] as const)("evaluates LCM(%s) as %s", (args, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=LCM(${args})`, value: { kind: "number", value: 999 } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});
