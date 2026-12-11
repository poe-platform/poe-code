import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["SKEWP(A7)", "#DIV/0!"],
  ["SKEWP(1)", "#DIV/0!"],
  ["SKEWP(1,2)", "#DIV/0!"],
  ["SKEWP(1,10)", "#DIV/0!"],
  ["SKEWP(A1:A5)", "#DIV/0!"],
  ["SKEWP({1;2})", "#DIV/0!"],
  ["SKEWP(5,5,5)", "#DIV/0!"],
  ["SKEWP(1,2,10)", 0.674555484545766],
  ["SKEWP(A1:A6)", 0.674555484545766],
  ["SKEWP(1,2,\"10\")", 0.674555484545766],
  ["SKEWP(1,2,3)", 0],
  ["SKEWP(1,2,1/0)", "#DIV/0!"],
  ["SKEW(1,2)", "#DIV/0!"],
  ["SKEW(1,2,10)", 1.6523167403329904],
  ["VARP(1)", 0], ["VARP(1,2)", 0.25],
  ["STDEVP(1)", 0], ["STDEVP(1,2)", 0.5],
  ["KURTP(1,2)", -2], ["KURT(1,2,10)", "#DIV/0!"]
] as const)("recalculates %s as %s", (expression, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1 } },
    { row: 1, column: 0, value: { kind: "number", value: 2 } },
    { row: 2, column: 0, value: { kind: "boolean", value: true } },
    { row: 3, column: 0, value: { kind: "string", value: "10" } },
    { row: 4, column: 0, value: { kind: "blank" } },
    { row: 5, column: 0, value: { kind: "number", value: 10 } },
    { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  expect(book.sheets[0]!.cells.at(-1)!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 13) }
    : { kind: "error", value: expected });
});
