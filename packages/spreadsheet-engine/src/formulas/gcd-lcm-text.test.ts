import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ['LCM(A1,A2)', 24], ['GCD(A1,A2)', 2],
  ['LCM(A1:A2)', 24], ['GCD(A1:A2)', 2],
  ['LCM({"8",6})', 24], ['GCD({"8",6})', 2],
  ['LCM(" 10 ",3)', 30], ['GCD(" 10 ",3)', 1],
  ['LCM(A3,3,A4)', 30], ['GCD(A3,3,A4)', 1],
  ['LCM("8.9",6)', 24], ['GCD("8.9",6)', 2],
  ['LCM("0",6)', 0], ['GCD("0",6)', 6],
  ['LCM("-8",6)', "#NUM!"], ['GCD("-8",6)', "#NUM!"],
  ['LCM("skip",6)', "#VALUE!"], ['GCD("skip",6)', "#VALUE!"],
  ['LCM("8",1/0)', "#DIV/0!"], ['GCD("8",1/0)', "#DIV/0!"],
  ['SUMSQ(A1:A2)', 36], ['MULTINOMIAL(A1:A2)', 1],
  ['HYPOT(A1:A2)', 6], ['G_PRODUCT(A1:A2)', 6], ['SUMA(A1:A2)', 6]
] as const)("evaluates numeric text in %s as %s", (expression, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "8" } },
    { row: 1, column: 0, value: { kind: "number", value: 6 } },
    { row: 2, column: 0, formula: '= " 10 "', value: { kind: "blank" } },
    { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells.at(-1)!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});
