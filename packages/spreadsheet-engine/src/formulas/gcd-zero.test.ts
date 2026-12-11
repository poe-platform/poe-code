import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["GCD(0,0)", 0], ["GCD({0,0,0})", 0], ["GCD(0.00037,0.0001)", 0],
  ["GCD(0)", 0], ["GCD(A1:A3)", 0], ["GCD(0,6)", 6], ["GCD(6,0)", 6],
  ["GCD(8,12)", 4], ["GCD(8.9,12.7)", 4], ["GCD(-1,2)", "#NUM!"],
  ["GCD(0,-1)", "#NUM!"], ["GCD(0,1/0)", "#DIV/0!"], ["LCM(0,6)", 0]
] as const)("evaluates %s as %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 1, formula, value: { kind: "blank" } },
    { row: 0, column: 0, value: { kind: "number", value: 0 } },
    { row: 1, column: 0, value: { kind: "number", value: 0.00037 } },
    { row: 2, column: 0, value: { kind: "number", value: 0.0001 } }
  ] }] }, {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});
