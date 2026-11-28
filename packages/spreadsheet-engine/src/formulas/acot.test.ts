import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["-1", 3 * Math.PI / 4],
  ["1", Math.PI / 4],
  ["0", Math.PI / 2],
  ["-0", Math.PI / 2],
  ["1e-300", Math.PI / 2],
  ["-1e-300", Math.PI / 2],
  ["1e300", 1e-300],
  ["-1e300", Math.PI]
] as const)("evaluates ACOT(%s) on Excel's principal branch", (input, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
    row: 0, column: 0, formula: `=ACOT(${input})`, value: { kind: "blank" }
  }] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
});
