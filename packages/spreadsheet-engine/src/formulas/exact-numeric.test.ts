import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012, calc_tests/TEXT/EXACT.xlsx, Sheet1!C12.
it.each([
  ['EXACT(1/3,0.333333333333333)', true],
  ['EXACT(0.333333333333333,1/3)', true],
  ['EXACT(1/3,0.333333333333334)', false],
  ['EXACT(1/3,"0.333333333333333")', true],
  ['EXACT(1/3,"0.3333333333333333")', false],
  ['EXACT(-1/3,"-0.333333333333333")', true],
  ['EXACT(2/3,"0.666666666666667")', true],
  ['EXACT(1.7976931348623157E308,"1.79769313486232E+308")', true],
  ['EXACT(1E100,"1E+100")', true],
  ['EXACT(0,"0")', true],
  ['EXACT(1,"1")', true],
  ['EXACT(1,"1.0")', false],
  ['EXACT(TRUE,"TRUE")', true],
  ['EXACT(TRUE,1)', false],
  ['EXACT("Ab","ab")', false],
  ['EXACT("e ","e")', false],
  ['EXACT("0.3333333333333333","0.333333333333333")', false],
  ['EXACT("","")', true]
] as const)("compares numeric text at Excel precision: %s", (formula, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: "=" + formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "boolean", value });
});

it("keeps full numeric precision and unrelated text coercion while propagating errors", () => {
  const formulas = ['=1/3', '=EXACT(A1,0.333333333333333)', '=A1&""',
    '=EXACT(1/0,"#DIV/0!")', '=EXACT("#N/A",NA())'];
  const original = { sheets: [{ id: "s", name: "Sheet1", cells: formulas.map((formula, row) =>
    ({ row, column: 0, formula, value: { kind: "blank" as const } })) }] };
  const cells = recalculateWorkbook(original, context, true).sheets[0]!.cells;
  expect(cells.map(cell => cell.value)).toEqual([
    { kind: "number", value: 1 / 3 }, { kind: "boolean", value: true },
    { kind: "string", value: "0.3333333333333333" },
    { kind: "error", value: "#DIV/0!" }, { kind: "error", value: "#N/A" }
  ]);
  expect(cells[0]!.cachedResult).toEqual({ kind: "number", value: 1 / 3 });
  expect(cells.map(cell => cell.formula)).toEqual(formulas);
  expect(original.sheets[0]!.cells.every(cell => cell.value.kind === "blank")).toBe(true);
});
