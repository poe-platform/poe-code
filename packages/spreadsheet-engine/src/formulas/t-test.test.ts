import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

function calculate(tails: string, type: string) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=TTEST({92;93;94;96;95},{102;103;104;106;107},${tails},${type})`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true).sheets[0]!.cells[0]!.value;
}

it.each([
  [1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3]
])("truncates fractional selectors for tails %s and type %s", (tails, type) => {
  const expected = calculate(String(tails), String(type));
  expect(expected.kind).toBe("number");
  expect(calculate(String(tails + 0.2), String(type))).toEqual(expected);
  expect(calculate(String(tails), String(type + 0.3))).toEqual(expected);
  expect(calculate(String(tails + 0.9), String(type + 0.9))).toEqual(expected);
});

it.each([
  ["0.9", "3", "#NUM!"], ["-1.2", "3", "#NUM!"], ["3", "3", "#NUM!"],
  ["2", "0.9", "#NUM!"], ["2", "-1.2", "#NUM!"], ["2", "4", "#NUM!"],
  ["1/0", "3", "#DIV/0!"], ["2", "1/0", "#DIV/0!"]
])("preserves selector errors for tails %s and type %s", (tails, type, value) => {
  expect(calculate(tails, type)).toEqual({ kind: "error", value });
});
