import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["MULTINOMIAL(TRUE,1,2)", "#VALUE!"], ["MULTINOMIAL(FALSE,1,2)", "#VALUE!"],
  ["MULTINOMIAL(1,2,TRUE)", "#VALUE!"], ["MULTINOMIAL(1,2,FALSE)", "#VALUE!"],
  ["MULTINOMIAL({TRUE,1,2})", "#VALUE!"], ["MULTINOMIAL({1;2;FALSE})", "#VALUE!"],
  ["MULTINOMIAL(A1,2)", "#VALUE!"], ["MULTINOMIAL(A3,2)", "#VALUE!"],
  ["MULTINOMIAL(A1:A2)", "#VALUE!"], ["MULTINOMIAL(A2:A3)", "#VALUE!"],
  ["MULTINOMIAL(1=1,2)", "#VALUE!"], ["MULTINOMIAL(A4,2)", "#VALUE!"],
  ["MULTINOMIAL(1,2,3)", 60], ["MULTINOMIAL(0,2,3)", 10],
  ["MULTINOMIAL(-1,2,3)", "#NUM!"], ["MULTINOMIAL(A5,2)", "#DIV/0!"],
  ["GCD(A1:A3)", "#VALUE!"], ["LCM(A1:A3)", "#VALUE!"], ["SUMSQ(A1:A3)", 4],
  ["SUMA(A1:A3)", 3], ["HYPOT(A1:A3)", 2], ["G_PRODUCT(A1:A3)", 2]
] as const)("evaluates %s as %s without changing other math functions' Boolean rules", (expression, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "boolean", value: true } },
    { row: 1, column: 0, value: { kind: "number", value: 2 } },
    { row: 2, column: 0, value: { kind: "boolean", value: false } },
    { row: 3, column: 0, formula: "=FALSE()", value: { kind: "blank" } },
    { row: 4, column: 0, formula: "=1/0", value: { kind: "blank" } },
    { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  const value = { kind: typeof expected === "number" ? "number" : "error", value: expected };
  expect(book.sheets[0]!.cells.at(-1)).toMatchObject({ value, cachedResult: value });
});
