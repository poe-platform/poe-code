import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import type { CellValue } from "@poe-code/spreadsheet-ast";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
};

for (const name of ["TBILLEQ", "TBILLPRICE", "TBILLYIELD"]) {
  it.each([
    { kind: "boolean", value: true },
    { kind: "boolean", value: false },
    { kind: "error", value: "#DIV/0!" },
    { kind: "error", value: "#N/A" }
  ] satisfies CellValue[])(`${name} validates $kind $value in every argument`, value => {
    for (const operand of ["A1", value.kind === "boolean" ? String(value.value).toUpperCase() : value.value]) {
      for (let index = 0; index < 3; index++) {
        const args = ["45000", "45030", name === "TBILLYIELD" ? "95" : ".05"];
        args[index] = operand;
        const formula = `=${name}(${args.join(",")})`;
        const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Bills", cells: [
          { row: 0, column: 0, value },
          { row: 0, column: 1, formula, value: { kind: "blank" } }
        ] }] }, context, true);
        expect(book.sheets[0]!.cells[1]!.value, formula).toEqual(value.kind === "error"
          ? value : { kind: "error", value: "#VALUE!" });
      }
    }
  });
}

it.each([
  ["TBILLEQ(20000,20182,.5)", 0.67843866171003719],
  ["TBILLEQ(2040,2400,.8)", 2.5066048253748145],
  ["TBILLEQ(DATE(2025,1,1),DATE(2026,1,1),.08)", 0.08640442726216278],
  ["TBILLEQ(2040.75,2400.25,.8)", 2.5066048253748145],
  ["TBILLEQ(1,366,0)", 0],
  ["TBILLEQ(1,361,1)", "#DIV/0!"],
  ["TBILLEQ(1,361,2)", "#NUM!"],
  ["TBILLEQ(1,184,2)", "#NUM!"],
  ["TBILLEQ(1,368,.08)", "#NUM!"],
  ["TBILLPRICE(1,361,.8)", 20],
  ["TBILLPRICE(45000,45030,.05)", 99.58333333333333],
  ["TBILLYIELD(1,361,20)", 4]
] as const)("calculates %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Bills", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) }
    : { kind: "error", value: expected });
});

it.each([182, 183, 200, 360, 365, 366])("prices a %s-day bill consistently with its bond-equivalent yield", days => {
  for (const discount of [1e-14, .08, .8]) {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Bills", cells: [
      { row: 0, column: 0, formula: `=TBILLEQ(DATE(2024,1,1),DATE(2024,1,1)+${days},${discount})`, value: { kind: "blank" } }
    ] }] }, context, true);
    const value = book.sheets[0]!.cells[0]!.value;
    expect(value.kind).toBe("number");
    if (value.kind !== "number") throw new Error("Expected a Treasury yield");
    const yieldRate = value.value;
    const price = 1 - discount * days / 360;
    const year = days === 366 ? 366 : 365;
    // Short bills accrue simple interest; longer bills compound across a
    // half-year period and the remaining fraction of the bill year.
    const redemption = days < 183
      ? price * (1 + yieldRate * days / 365)
      : price * (1 + yieldRate / 2) * (1 + yieldRate * (days / year - .5));
    expect(redemption).toBeCloseTo(1, 12);
    if (discount === 1e-14) expect(yieldRate / discount).toBeCloseTo(year / 360, 12);
  }
});

for (const dateSystem of ["1900", "1904"] as const) {
  for (const name of ["TBILLPRICE", "TBILLYIELD", "TBILLEQ"] as const) {
    it.each([
      ["DATE(2024,1,1)", "DATE(2025,1,1)", 366],
      ["DATE(2023,3,1)", "DATE(2024,3,1)", 366],
      ["DATE(2024,1,1)+.75", "DATE(2025,1,1)+.999999", 366],
      ["DATE(1940,1,30)", "DATE(1941,1,30)", 366],
      ["DATE(2024,1,2)", "DATE(2025,1,1)", 365],
      ["DATE(2025,1,1)", "DATE(2026,1,1)", 365],
      ["DATE(2024,2,29)", "DATE(2025,2,28)", 365],
      ["DATE(2023,2,28)", "DATE(2024,2,29)", undefined],
      ["DATE(2024,2,29)", "DATE(2025,3,1)", undefined],
      ["DATE(2024,1,1)", "DATE(2025,1,2)", undefined],
      ["DATE(2025,1,1)", "DATE(2026,1,2)", undefined],
      ["DATE(2024,1,2)", "DATE(2024,1,1)", undefined]
    ] as const)(`${name} validates %s to %s by calendar anniversary (${dateSystem})`, (start, end, days) => {
      const book = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Bills", cells: [
        { row: 0, column: 0, formula: `=${name}(${start},${end},${name === "TBILLYIELD" ? 93.9 : .5})`, value: { kind: "blank" } }
      ] }] }, context, true);
      const expected = days === undefined ? "#NUM!" : name === "TBILLPRICE"
        ? days === 366 ? 49.16666666666667 : 49.30555555555556
        : name === "TBILLYIELD" ? (100 - 93.9) / 93.9 * 360 / days
        : days === 366 ? 0.8522961312491701 : 0.8482759796652481;
      expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
        ? { kind: "number", value: expect.closeTo(expected, 12) }
        : { kind: "error", value: expected });
    });
  }
}
