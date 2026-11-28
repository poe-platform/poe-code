import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ["TBILLEQ(20000,20182,.5)", 0.67843866171003719],
  ["TBILLEQ(2040,2400,.8)", 2.5066048253748145],
  ["TBILLEQ(DATE(2025,1,1),DATE(2026,1,1),.08)", 0.08640442726216278],
  ["TBILLEQ(2040.75,2400.25,.8)", 2.5066048253748145],
  ["TBILLEQ(1,366,0)", 0],
  ["TBILLEQ(1,361,1)", "#DIV/0!"],
  ["TBILLEQ(1,361,2)", "#NUM!"],
  ["TBILLEQ(1,184,2)", "#NUM!"],
  ["TBILLEQ(1,367,.08)", "#NUM!"],
  ["TBILLPRICE(1,361,.8)", 20],
  ["TBILLYIELD(1,361,20)", 4]
] as const)("calculates %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Bills", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) }
    : { kind: "error", value: expected });
});

it.each([182, 183, 200, 360, 365])("prices a %s-day bill consistently with its bond-equivalent yield", days => {
  for (const discount of [1e-14, .08, .8]) {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Bills", cells: [
      { row: 0, column: 0, formula: `=TBILLEQ(1,${1 + days},${discount})`, value: { kind: "blank" } }
    ] }] }, context, true);
    const value = book.sheets[0]!.cells[0]!.value;
    expect(value.kind).toBe("number");
    if (value.kind !== "number") throw new Error("Expected a Treasury yield");
    const yieldRate = value.value;
    const price = 1 - discount * days / 360;
    // Short bills accrue simple interest; longer bills compound across a
    // half-year period and the remaining fraction of a 365-day year.
    const redemption = days < 183
      ? price * (1 + yieldRate * days / 365)
      : price * (1 + yieldRate / 2) * (1 + yieldRate * (days / 365 - .5));
    expect(redemption).toBeCloseTo(1, 12);
    if (discount === 1e-14) expect(yieldRate / discount).toBeCloseTo(365 / 360, 12);
  }
});
